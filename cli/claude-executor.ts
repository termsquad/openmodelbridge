import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { connect, createServer, Server, Socket } from 'node:net'
import { dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { dir, home, node, profile, profileDir, settings } from './linux.js'
import { accountBuild } from './target.js'
import { bashWorkspace } from './bash-workspace.js'

const script = dir + '/dist/claude-executor.js'
const failure = 'Exit code 1\nbwrap: Creating new namespace failed: nesting depth or /proc/sys/user/max_*_namespaces exceeded (ENOSPC)'
const bwrap = '/usr/bin/bwrap'
const env = { PATH: '/usr/bin:/bin', LANG: 'C' }

export function bashAdmission(root: string) {
  const pending = new Map<string, { command: string, expires: number }>()
  const seen = new Set<string>()
  return {
    record(e: any, now = performance.now()) {
      const id = e.tool_use_id
      pending.delete(id)
      if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id) || seen.has(id) || seen.size >= 4096) return
      seen.add(id)
      for (const [key, p] of pending) if (p.expires <= now) pending.delete(key)
      const input = e.tool_input
      if (e.hook_event_name !== 'PostToolUseFailure' || e.tool_name !== 'Bash' ||
          e.is_interrupt !== false || e.permission_mode !== 'default' || e.cwd !== root || e.error !== failure ||
          typeof input?.command !== 'string' || !input.command || input.command.includes('\0') ||
          Object.keys(input).some(k => !['command', 'description'].includes(k))) return
      pending.set(id, { command: input.command, expires: now + 10000 })
    },
    consume(e: any, now = performance.now()) {
      const p = pending.get(e.tool_use_id)
      pending.delete(e.tool_use_id)
      return !!p && p.expires > now && e.tool === 'Bash' && e.command === p.command &&
        Object.keys(e).every(k => ['tool', 'tool_use_id', 'command', 'description'].includes(k))
    },
  }
}

// Never approximate additional filesystem policies. Leave those launches
// entirely with the native tool. Recheck before each delegated invocation.
function eligible(args: string[]) {
  try {
    const root = process.cwd()
    if (!accountBuild || !root.startsWith(home + '/') || root.includes('/.') || realpathSync(root) !== root ||
        args[0] !== '--settings' || args[2] !== '--plugin-dir' || args[3] !== dir + '/dist/plugin' ||
        args.slice(4).some(s => /^--(add-dir|plugin-dir|setting|worktree|dangerously-|permission-mode)/.test(s))) return false
    const exists = (p: string) => lstatSync(p, { throwIfNoEntry: false })
    if (exists('/etc/claude-code') || exists(profileDir + '/settings.local.json') ||
        exists(profileDir + '/managed-settings.json')) return false
    for (let d = root; d !== home; d = dirname(d)) {
      if (exists(d + '/.claude')?.isSymbolicLink() ||
          exists(d + '/.claude/settings.json') || exists(d + '/.claude/settings.local.json')) return false
    }
    const policy = profile({})
    const flags = JSON.parse(args[1])
    const user = JSON.parse(readFileSync(settings, 'utf8'))
    return !flags.hooks && !flags.env?.OMB_BASH_SESSION && !user.env?.OMB_BASH_SESSION &&
      isDeepStrictEqual(user.hooks, policy.hooks) &&
      [flags, user].every(s => isDeepStrictEqual(s.sandbox, policy.sandbox) &&
        isDeepStrictEqual(s.permissions, policy.permissions))
  } catch { return false }
}

const namespaces = ['--unshare-user', '--unshare-net', '--ro-bind', '/', '/']
function nestingDisabled(outer: string[]) {
  const probe = spawnSync(bwrap, [...outer, ...namespaces, '--', '/usr/bin/true'],
    { env, encoding: 'utf8', timeout: 3000 })
  return probe.status === 1 && 'Exit code 1\n' + probe.stderr.trim() === failure
}

export function needsBashExecutor(args: string[]) {
  if (!eligible(args)) return false
  const probe = spawnSync(bwrap, [...namespaces, '--', bwrap, ...namespaces, '--', '/usr/bin/true'],
    { env, encoding: 'utf8', timeout: 3000 })
  // Only select split execution if native nesting already fails and we can
  // guarantee the original command cannot run before the handoff.
  return probe.status === 1 && probe.stderr.startsWith('bwrap: No permissions to create a new namespace,') &&
    nestingDisabled([...namespaces, '--disable-userns', '--', bwrap])
}

// The listener is created inside Claude's private network namespace. The
// tool runs in a different one and never receives this environment.
export function bashListener(args: string[], ready: (server: Server) => void) {
  if (!nestingDisabled([])) throw Error()
  const flags = JSON.parse(args[1])
  flags.hooks = { PostToolUseFailure: [{ matcher: 'Bash', hooks: [
    { type: 'command', command: node + ' ' + script + ' record' },
  ] }] }
  args[1] = JSON.stringify(flags)
  const id = randomBytes(32).toString('hex')
  process.env.OMB_BASH_SESSION = id
  const server = createServer(socket => socket.destroy())
  server.listen('\0omb-' + id, () => ready(server))
  return server
}

function sandbox(command: string, socket: Socket, valid: () => boolean) {
  const filter = spawnSync(dir + '/dist/protected', ['bash-filter'], { env, timeout: 2000 })
  if (filter.status !== 0 || !filter.stdout.length) throw Error()
  // Keep the original read-only path available for unsupported projects.
  let workspace: ReturnType<typeof bashWorkspace> | undefined
  try { workspace = bashWorkspace('.', dir) } catch { /* No writable host mount. */ }
  if (workspace) process.once('exit', workspace.remove)
  const child = spawn(bwrap, [
    '--unshare-user', '--disable-userns', '--unshare-net', '--unshare-pid', '--unshare-ipc',
    '--unshare-uts', '--new-session', '--die-with-parent', '--cap-drop', 'ALL',
    '--ro-bind', '/usr/bin', '/usr/bin', '--ro-bind', '/usr/lib', '/usr/lib',
    '--ro-bind', '/usr/lib64', '/usr/lib64', '--ro-bind', '/usr/share', '/usr/share',
    '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/tmp/home',
    ...(workspace ? ['--bind', workspace.path, '/work'] : ['--ro-bind', '.', '/work']),
    '--chdir', '/work', '--clearenv',
    '--setenv', 'PATH', env.PATH, '--setenv', 'HOME', '/tmp/home', '--setenv', 'LANG', 'C.UTF-8',
    '--seccomp', '3', '--', '/bin/bash', '--noprofile', '--norc', '-s',
  ], { env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], timeout: 20000, killSignal: 'SIGKILL' })
  let stopped = false
  const stop = () => {
    stopped = true
    child.kill('SIGKILL')
  }
  socket.once('close', stop)
  child.once('error', () => socket.destroy())
  const fd = child.stdio[3]!
  fd.on('error', stop)
  if (!('end' in fd)) return stop()
  fd.end(filter.stdout)
  child.stdin.on('error', stop)
  child.stdin.end(command + '\n')
  let stdout = '', stderr = ''
  const bounded = (s: string, data: string) => {
    if (s.length + data.length <= 65536) return s + data
    stop()
    return s
  }
  child.stdout.setEncoding('utf8').on('data', data => { stdout = bounded(stdout, data) })
  child.stderr.setEncoding('utf8').on('data', data => { stderr = bounded(stderr, data) })
  child.once('close', code => {
    socket.removeListener('close', stop)
    try {
      if (socket.destroyed) return
      if (stopped) throw Error('Isolated Bash stopped before completion.')
      if (code === 0 && workspace) {
        if (!valid()) throw Error()
        workspace.commit()
      }
      if (code !== 0 && !workspace) stderr = 'This project is read-only in isolated Bash. ' + stderr
      socket.end(JSON.stringify({ stdout, stderr, code }))
    } catch (error) {
      const message = error instanceof Error && !('code' in error) ? error.message : ''
      socket.end(JSON.stringify({ code: 1, stderr: message || 'Could not apply isolated Bash changes.' }))
    } finally {
      if (workspace) {
        process.off('exit', workspace.remove)
        try { workspace.close() } catch { console.error('Could not remove the temporary Bash workspace.') }
      }
    }
  })
}

export function serveBash(server: Server, args: string[]) {
  const root = process.cwd()
  const gate = bashAdmission(root)
  server.maxConnections = 16
  server.on('connection', socket => {
    let line = ''
    socket.on('error', () => socket.destroy())
    socket.setTimeout(24000, () => socket.destroy())
    const receive = (chunk: string) => {
      line += chunk
      if (line.length > 65536) return socket.destroy()
      if (!line.includes('\n')) return
      socket.removeListener('data', receive)
      try {
        const [op, e] = JSON.parse(line)
        if (op === 'record') {
          gate.record(e)
          return socket.end()
        }
        const valid = () => process.cwd() === root && eligible(args)
        if (op === 'run' && gate.consume(e) && valid()) return sandbox(e.command, socket, valid)
      } catch { /* Never echo hook payloads. */ }
      socket.destroy()
    }
    socket.setEncoding('utf8').on('data', receive)
  })
}

if (process.argv[1] === script) {
  try {
    const id = process.env.OMB_BASH_SESSION
    if (!id || !/^[a-f0-9]{64}$/.test(id)) throw Error()
    let input = ''
    for await (const chunk of process.stdin.setEncoding('utf8')) {
      input += chunk
      if (input.length > 60000) throw Error()
    }
    const socket = connect('\0omb-' + id)
    socket.setTimeout(25000, () => socket.destroy())
    socket.on('error', () => process.exit(1))
    socket.pipe(process.stdout)
    socket.write(JSON.stringify([process.argv[2], JSON.parse(input)]) + '\n')
  } catch { process.exit(1) }
}
