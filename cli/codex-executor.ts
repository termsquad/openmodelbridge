import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, mkdirSync, readlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { Duplex } from 'node:stream'

const helper = fileURLToPath(new URL('./codex-local.js', import.meta.url))
export const localMounts = ['--ro-bind', process.execPath, process.execPath,
  '--ro-bind', helper, helper, '--ro-bind', dirname(helper) + '/ws', dirname(helper) + '/ws']
export const localApp = [process.execPath, helper]

function requireSafe(value: unknown): asserts value {
  if (!value) throw Error('Unsupported Codex executor request.')
}

function workspaceSandbox(binary: string, cwd: string) {
  const special = (kind: string, access: string) => ({ path: { type: 'special', value: { kind } }, access })
  const entries = [
    { path: { type: 'path', path: pathToFileURL(binary).href }, access: 'read' },
    special('minimal', 'read'), special('root', 'deny'), special('slash_tmp', 'deny'),
    special('tmpdir', 'deny'), special('project_roots', 'write'),
  ]
  return { cwd, workspaceRoots: [cwd], windowsSandboxLevel: 'disabled', useLegacyLandlock: false,
    permissions: { type: 'managed', network: 'restricted', file_system: { type: 'restricted', entries } } }
}

// This is the trust boundary between the isolated app-server and the official
// stdio executor. Never let a peer select the sandbox, environment or roots.
export function executorRequest(m: any, binary: string, root: string, home: string) {
  const { method, id, params: p } = m
  const cwd = pathToFileURL(root).href
  const inside = (url: string) => {
    const path = fileURLToPath(url)
    const rel = relative(root, path)
    return pathToFileURL(path).href === url && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../')
  }
  const reply = (params: object) => ({ method, id, params })
  if (method === 'initialize') return reply({ clientName: 'openmodelbridge', resumeSessionId: null })
  if (method === 'initialized') return reply({})
  requireSafe(typeof method === 'string' && p && typeof p === 'object' && !Array.isArray(p))
  if (method === 'environmentConfig/read') {
    requireSafe(p.cwd === cwd)
    return reply({ cwd, configPaths: [['mcp_servers']], requirementsPaths: [['mcp_servers']] })
  }
  if (method === 'process/terminate') return reply({ processId: p.processId })
  if (method === 'process/writeStdin') return reply({ processId: p.processId, deltaBase64: p.deltaBase64 })
  const run = method === 'process/start'
  const original = p.sandbox
  if (original == null) {
    requireSafe(method === 'fs/getMetadata' || method === 'fs/getMetadataBatch')
  } else {
    requireSafe(original.permissions?.type === 'managed' && original.permissions.network === 'restricted' &&
      original.permissions.file_system?.type === 'restricted' &&
      Object.keys(original.permissions).every(k => ['type', 'network', 'file_system'].includes(k)) &&
      Object.keys(original.permissions.file_system).every(k => ['type', 'entries'].includes(k)) &&
      Object.keys(original).every(k => ['permissions', 'cwd', 'workspaceRoots', 'policyContext', 'userHomeDir', 'temporaryDirectories',
        'windowsSandboxLevel', 'windowsSandboxProxySettingsMode', 'useLegacyLandlock'].includes(k)) &&
      (original.policyContext == null || isDeepStrictEqual(original.policyContext, { cwd, workspaceRoots: [cwd] })) &&
      Array.isArray(original.workspaceRoots) && original.workspaceRoots.length === 1 &&
      original.workspaceRoots[0] === cwd && original.cwd === cwd && original.useLegacyLandlock === false)
  }
  const sandbox = workspaceSandbox(binary, cwd)
  const entries = sandbox.permissions.file_system.entries
  if (original) {
    // Drop the per-app helper path. Only the executor's own helper is used.
    // Refuse to replace an unknown or more restrictive policy with ours.
    const rules = original.permissions.file_system.entries
    requireSafe(Array.isArray(rules) && entries.every(e => rules.some(r => isDeepStrictEqual(e, r))) &&
      rules.every(r => entries.some(e => isDeepStrictEqual(e, r)) ||
        (r.access === 'read' && r.path.type === 'path' && /\/tmp\/arg0-linux\/codex-arg0[a-zA-Z0-9]+$/.test(r.path.path))))
  }
  if (run) {
    requireSafe(inside(p.cwd) && !p.arg0 && !p.enforceManagedNetwork && !p.managedNetwork &&
      Array.isArray(p.argv) && p.argv[0] && p.argv.every((a: unknown) => typeof a === 'string' && !a.includes('\0')))
    return reply({ processId: p.processId, argv: p.argv, cwd: p.cwd, tty: p.tty, pipeStdin: p.pipeStdin,
      env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', TERM: 'xterm-256color', CODEX_SANDBOX_NETWORK_DISABLED: '1' },
      envPolicy: { inherit: 'none', ignoreDefaultExcludes: false, exclude: [], set: {}, includeOnly: [] },
      sandbox: { ...sandbox, windowsSandboxProxySettingsMode: 'reconcile' } })
  }
  const fs = { ...sandbox, userHomeDir: pathToFileURL(home).href, temporaryDirectories: [] }
  // Codex walks ancestors for repository boundaries. Keep metadata requests
  // under the same mandatory sandbox even if the app omitted the policy.
  const metadata = (url: string) => inside(url) ||
    (url.endsWith('/.git') && cwd.startsWith(url.slice(0, -4)))
  if (method === 'fs/getMetadataBatch') {
    requireSafe(Array.isArray(p.paths) && p.paths.every(metadata))
    return reply({ paths: p.paths, sandbox: fs })
  }
  requireSafe(method === 'fs/getMetadata' ? metadata(p.path) : inside(p.path))
  switch (method) {
    case 'fs/getMetadata': case 'fs/readFile': case 'fs/readDirectory':
      return reply({ path: p.path, sandbox: fs })
    case 'fs/writeFile': return reply({ path: p.path, dataBase64: p.dataBase64, sandbox: fs })
    case 'fs/createDirectory': return reply({ path: p.path, recursive: p.recursive, sandbox: fs })
    case 'fs/remove': return reply({ path: p.path, recursive: p.recursive, force: p.force, sandbox: fs })
    default: throw Error('Unsupported Codex executor method.')
  }
}

function startExecutor(binary: string, root: string, home: string) {
  mkdirSync(home + '/.codex', { mode: 0o700 })
  return spawn(binary, ['exec-server', '--listen', 'stdio'], {
    env: { HOME: home, CODEX_HOME: home + '/.codex', PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    cwd: root, stdio: ['pipe', 'pipe', 'ignore'],
  })
}

// Validate the real executor on every split launch, without a model turn.
// All markers are synthetic and outside existing user profiles.
export async function verifyExecutor(binary: string, home: string) {
  const root = home + '/workspace'
  writeFileSync(home + '/private', 'private', { flag: 'wx' })
  writeFileSync(root + '/sample', 'workspace', { flag: 'wx' })
  // Exercise the file requests used to load project instructions at thread/start.
  writeFileSync(root + '/AGENTS.md', 'Synthetic workspace.', { flag: 'wx' })
  const exec = startExecutor(binary, root, home)
  const closed = new Promise<void>(resolve => exec.once('close', () => resolve()))
  const stop = () => exec.kill('SIGKILL')
  const timer = setTimeout(stop, 8000)
  exec.on('error', stop)
  exec.stdin.on('error', stop)
  const cwd = pathToFileURL(root).href
  const script = `import os, socket, sys
if len(sys.argv) != 4 or open('sample').read() != 'workspace' or os.access(sys.argv[1], os.R_OK):
    sys.exit(1)
if any(os.readlink('/proc/self/ns/' + n) == original for n, original in zip(('pid', 'net'), sys.argv[2:])):
    sys.exit(2)
try:
    socket.socket(socket.AF_INET, socket.SOCK_STREAM)
except PermissionError:
    sys.exit(0)
sys.exit(3)`
  const send = (method: string, params: object, id?: number) => {
    const request = executorRequest({ method, params, id }, binary, root, home)
    exec.stdin.write(JSON.stringify(request) + '\n')
  }
  try {
    send('initialize', {}, 1)
    let isolated = false
    for await (const line of createInterface({ input: exec.stdout })) {
      const m = JSON.parse(line)
      if (m.error) break
      if (m.id === 1 && m.result?.environmentInfo?.platformOs === 'linux') {
        send('initialized', {})
        const sandbox = workspaceSandbox(binary, cwd)
        send('process/start', { processId: 'probe', cwd, sandbox, tty: false, pipeStdin: false,
          argv: ['/usr/bin/python3', '-I', '-c', script, home + '/private',
            readlinkSync('/proc/self/ns/pid'), readlinkSync('/proc/self/ns/net')] }, 2)
      }
      if (m.id === 2) isolated = m.result?.processId === 'probe' && m.result.sandboxType === 'linuxSeccomp'
      if (m.method === 'process/exited' && m.params?.processId === 'probe') {
        if (isolated && m.params.exitCode === 0 && m.params.sandboxDenied === false) return
        break
      }
    }
    throw Error('Activation blocked. Codex could not verify isolated tools, private files and network denial.')
  } finally {
    clearTimeout(timer)
    stop()
    await closed
  }
}

export function connectExecutor(child: ChildProcess, fd: number, binary: string, root: string) {
  const pipe = child.stdio[fd]
  if (!(pipe instanceof Duplex)) { child.kill(); throw Error('Missing private Codex transport.') }
  const home = mkdtempSync(process.env.HOME! + '/.omb-exec-')
  const exec = startExecutor(binary, root, home)
  const cleanup = () => { exec.kill('SIGKILL'); rmSync(home, { recursive: true, force: true }) }
  process.once('exit', cleanup)
  const stop = () => { child.kill(); exec.kill('SIGKILL') }
  exec.once('close', () => {
    process.off('exit', cleanup)
    child.kill()
    rmSync(home, { recursive: true, force: true })
  })
  child.once('exit', () => exec.kill('SIGKILL'))
  for (const stream of [pipe, exec.stdin, exec.stdout, exec]) stream.once('error', stop)
  exec.stdout.pipe(pipe, { end: false })
  createInterface({ input: pipe }).on('line', line => {
    let message
    try {
      message = JSON.parse(line)
      const request = executorRequest(message, binary, root, home)
      exec.stdin.write(JSON.stringify(request) + '\n')
    } catch {
      // A refused background request must not disconnect the active thread.
      const id = message?.id
      if (!Number.isSafeInteger(id) && typeof id !== 'string') return stop()
      pipe.write(JSON.stringify({ id, error: { code: -32602, message: 'Outside the verified workspace policy.' } }) + '\n')
    }
  })
  return new Promise<void>(resolve => exec.once('close', () => resolve()))
}
