import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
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
const modes = new Set(['default', 'manual', 'acceptEdits', 'auto'])
const maxTimeout = 600000

function foreground(input: any) {
  return typeof input?.command === 'string' && input.command.length > 0 && !input.command.includes('\0') &&
    (input.run_in_background === undefined || input.run_in_background === false) &&
    (input.timeout === undefined || (Number.isSafeInteger(input.timeout) && input.timeout > 0 && input.timeout <= maxTimeout)) &&
    Object.keys(input).every(k => ['command', 'description', 'timeout', 'run_in_background'].includes(k))
}

export function bashAdmission(root: string) {
  const pending = new Map<string, { command: string, timeout?: number, expires: number }>()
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
          e.is_interrupt !== false || !modes.has(e.permission_mode) || e.cwd !== root || e.error !== failure ||
          !foreground(input)) return
      pending.set(id, { command: input.command, timeout: input.timeout, expires: now + 10000 })
    },
    consume(e: any, now = performance.now()) {
      const p = pending.get(e.tool_use_id)
      pending.delete(e.tool_use_id)
      const { tool, tool_use_id, ...input } = e
      return !!p && p.expires > now && tool === 'Bash' && input.command === p.command &&
        input.timeout === p.timeout && foreground(input)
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
        args.slice(4).some((s, i) => /^--(add-dir|plugin-dir|setting|worktree|dangerously-)/.test(s) ||
          (s.startsWith('--permission-mode') && !modes.has(s === '--permission-mode' ? args[i + 5] : s.split('=')[1])))) return false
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

// Probe the actual project and state filesystems without running user code.
// Older Bubblewrap builds retain the original private copy.
function supportsOverlay() {
  const tmp = mkdtempSync(dir + '/overlay-')
  try {
    for (const name of ['work', 'upper']) mkdirSync(tmp + '/' + name, { mode: 0o700 })
    return spawnSync(bwrap, ['--unshare-user', '--disable-userns', '--unshare-net', '--unshare-pid',
      '--die-with-parent', '--cap-drop', 'ALL', '--ro-bind', '/usr', '/usr',
      '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
      '--overlay-src', '.', '--overlay', tmp + '/upper', tmp + '/work', '/work', '--', '/usr/bin/true'],
      { env, stdio: 'ignore', timeout: 3000 }).status === 0
  } finally {
    const scratch = tmp + '/work/work'
    if (lstatSync(scratch, { throwIfNoEntry: false })?.isDirectory()) chmodSync(scratch, 0o700)
    rmSync(tmp, { recursive: true, force: true })
  }
}

function sandbox(command: string, timeout: number, socket: Socket, valid: () => boolean) {
  const filter = spawnSync(dir + '/dist/protected', ['bash-filter'], { env, timeout: 2000 })
  if (filter.status !== 0 || !filter.stdout.length) throw Error()
  // Keep the original read-only path available for unsupported projects.
  let workspace: ReturnType<typeof bashWorkspace> | undefined
  const overlay = supportsOverlay()
  try { workspace = bashWorkspace('.', dir, overlay) } catch { /* No writable host mount. */ }
  if (workspace) process.once('exit', workspace.remove)
  const child = spawn(bwrap, [
    '--unshare-user', '--disable-userns', '--unshare-net', '--unshare-pid', '--unshare-ipc',
    '--unshare-uts', '--new-session', '--die-with-parent', '--cap-drop', 'ALL',
    '--ro-bind', '/usr/bin', '/usr/bin', '--ro-bind', '/usr/lib', '/usr/lib',
    '--ro-bind', '/usr/lib64', '/usr/lib64', '--ro-bind', '/usr/share', '/usr/share',
    '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/tmp/home',
    ...(workspace?.mounts ?? ['--ro-bind', '.', '/work']),
    '--chdir', '/work', '--clearenv',
    '--setenv', 'PATH', env.PATH, '--setenv', 'HOME', '/tmp/home', '--setenv', 'LANG', 'C.UTF-8',
    '--seccomp', '3', '--', '/bin/bash', '--noprofile', '--norc', '-s',
  ], { env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] })
  let stopped = false
  const stop = () => {
    stopped = true
    child.kill('SIGKILL')
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    stop()
  }, timeout)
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
    clearTimeout(timer)
    socket.removeListener('close', stop)
    try {
      if (socket.destroyed) return
      if (timedOut) throw Error('Isolated Bash timed out after ' + timeout + ' ms. No files were saved.')
      if (stopped) throw Error('Isolated Bash stopped before completion.')
      if (code === 0 && workspace) {
        if (!valid()) throw Error()
        if (overlay && spawnSync(dir + '/dist/protected', ['bash-overlay-check'],
          { cwd: workspace.path, env, stdio: 'ignore', timeout: 3000 }).status !== 0)
          throw Error('Unsupported overlay changes. No files were saved.')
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
        if (op === 'run' && gate.consume(e) && valid()) {
          socket.setTimeout(maxTimeout)
          return sandbox(e.command, e.timeout ?? 120000, socket, valid)
        }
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
    socket.setTimeout(process.argv[2] === 'run' ? maxTimeout : 25000, () => socket.destroy())
    socket.on('error', () => process.exit(1))
    socket.pipe(process.stdout)
    socket.write(JSON.stringify([process.argv[2], JSON.parse(input)]) + '\n')
  } catch { process.exit(1) }
}
