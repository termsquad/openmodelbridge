import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { connectExecutor, localMounts, localApp, verifyExecutor } from './codex-executor.js'
import { createInterface } from 'node:readline'

const policy = '/etc/codex/requirements.toml'
const hook = '/usr/local/bin/termsquad mcp-permission-hook'
const conflict = 'Activation blocked. Codex '

function trusted(path: string, directory = false) {
  const stat = lstatSync(path)
  if (stat.uid || stat.mode & 0o022 || !(directory ? stat.isDirectory() : stat.isFile()))
    throw Error(conflict + 'managed policy or hook has unsafe ownership or permissions.')
}

// Only the system permission bridge is compatible with the isolated profiles.
// Reject unknown policy inputs rather than ignoring keys an older CLI drops.
export function managedHooks(profile?: string) {
  if (!lstatSync('/etc/codex', { throwIfNoEntry: false })) return false
  trusted('/etc/codex', true)
  if (readdirSync('/etc/codex').some(name => name !== 'requirements.toml'))
    throw Error(conflict + 'has additional managed configuration under /etc/codex that cannot be verified.')
  if (!lstatSync(policy, { throwIfNoEntry: false })) return false
  trusted(policy)
  try {
    const read = (file: string) => JSON.parse(execFileSync('/usr/bin/python3', ['-I', '-c',
      'import json,sys,tomllib; print(json.dumps(tomllib.load(open(sys.argv[1],"rb"))))', file],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 3000 }))
    const requirements = read(policy)
    if (!Object.keys(requirements).length) return false
    const extra = Object.keys(requirements).find(key => key !== 'hooks')
    if (extra) throw Error(conflict + 'cannot verify managed requirement ' +
      (/^[a-z_]+$/.test(extra) ? extra : 'in requirements.toml') + ' with both provider profiles.')
    const rules = requirements.hooks?.PermissionRequest
    const entry = rules?.[0]?.hooks?.[0]
    if (Object.keys(requirements.hooks).join() !== 'PermissionRequest' || rules?.length !== 1 ||
        rules[0].matcher !== 'Bash|apply_patch' || rules[0].hooks.length !== 1 ||
        Object.keys(rules[0]).some(k => !['matcher', 'hooks'].includes(k)) ||
        Object.keys(entry).some(k => !['type', 'command', 'timeout', 'statusMessage'].includes(k)) ||
        entry.type !== 'command' || entry.command !== hook || entry.timeout !== 310)
      throw Error(conflict + 'managed hooks are incompatible with the isolated permission bridge.')
    trusted('/usr/local/bin/termsquad')
    if (!(lstatSync('/usr/local/bin/termsquad').mode & 0o111)) throw Error(conflict + 'permission hook is not executable.')
    if (profile && (existsSync(profile + '/hooks.json') ||
        (existsSync(profile + '/config.toml') && read(profile + '/config.toml').hooks)))
      throw Error(conflict + 'cannot enable managed hooks alongside personal hooks.')
    return true
  } catch (e) {
    if (e instanceof Error && e.message.startsWith(conflict)) throw e
    throw Error(conflict + 'cannot verify requirements.toml or the permission bridge. Check Python tomllib and the managed executable.')
  }
}

export function verifyCodex(results: any[], binary: string, managed: boolean) {
  const [init, requirements, config, list, models, threads] = results
  if (init?.platformOs !== 'linux' || !Array.isArray(models?.data) || !Array.isArray(threads?.data))
    throw Error('Unsupported Codex CLI. OpenModelBridge requires Linux app-server model and thread listing.')
  const cfg = config?.config
  const p = cfg?.permissions?.['omb-workspace']
  const fs = p?.filesystem
  // Codex serializes unused settings as null. Reject effective grants beyond
  // the profile we requested, even when every expected entry is present.
  const extra = (values: object, allowed: string[]) =>
    Object.entries(values).some(([key, value]) => value != null && !allowed.includes(key))
  if (cfg?.default_permissions !== 'omb-workspace' || p?.extends !== ':workspace' || p.network?.enabled !== false || fs?.[':root'] !== 'deny' ||
      fs[':minimal'] !== 'read' || fs[':tmpdir'] !== 'deny' || fs[':slash_tmp'] !== 'deny' ||
      fs[binary] !== 'read' || extra(fs, [':root', ':minimal', ':tmpdir', ':slash_tmp', binary]) ||
      extra(p.network, ['enabled']) || p.workspace_roots != null || p.credentials != null ||
      cfg.features?.plugins !== false || cfg.features.hooks !== managed)
    throw Error(conflict + 'cannot enforce the isolated workspace and network policy.')
  const row = list?.data?.[0]
  if (!requirements || !('requirements' in requirements) || list?.data?.length !== 1 ||
      row.errors?.length !== 0 || row.warnings?.length !== 0 || row.hooks?.length !== Number(managed))
    throw Error(conflict + 'could not verify the effective managed hooks.')
  const required = requirements.requirements?.hooks
  if (!managed && required)
    throw Error(conflict + 'reported additional hook requirements outside the verified system policy.')
  const h = row.hooks[0]
  const rules = required?.PermissionRequest
  const actions = rules?.[0]?.hooks
  if (managed && (!Array.isArray(rules) || rules.length !== 1 || rules[0]?.matcher !== 'Bash|apply_patch' ||
      !Array.isArray(actions) || actions.length !== 1 || actions[0]?.type !== 'command' ||
      actions[0].command !== hook || actions[0].timeoutSec !== 310 || actions[0].async !== false ||
      Object.entries(required).some(([key, value]) => key !== 'PermissionRequest' && value != null &&
        !(Array.isArray(value) && value.length === 0)) ||
      h.command !== hook || h.sourcePath !== policy || !h.enabled || !h.isManaged || h.trustStatus !== 'managed' ||
      h.eventName !== 'permissionRequest' || h.matcher !== 'Bash|apply_patch' || h.timeoutSec !== 310))
    throw Error(conflict + 'did not activate the required TermSquad PermissionRequest hook.')
}

// Query the installed app-server without user settings, login, network or turns.
export async function inspectCodex(binary: string, flags: string[], managed: boolean) {
  try {
    await probe(binary, flags, managed, '/home/omb-probe', false)
    return false
  } catch (e) {
    if (e !== nested) throw e
  }
  const root = mkdtempSync(process.env.HOME! + '/.omb-probe-')
  try {
    mkdirSync(root + '/workspace', { mode: 0o700 })
    await verifyExecutor(binary, root)
    await probe(binary, flags, managed, root, true)
    return true
  } finally { rmSync(root, { recursive: true, force: true }) }
}

const nested = Error('Nested Bubblewrap namespaces are denied.')

// Only consider the separate executor after a failed thread/start and an
// independent nesting failure. Diagnostic wording varies by CLI and locale.
function nestingDenied() {
  const box = ['--unshare-user', '--unshare-pid', '--unshare-net', '--die-with-parent',
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--']
  const result = spawnSync('bwrap', [...box, 'bwrap', ...box, '/usr/bin/true'], {
    env: { PATH: '/usr/local/bin:/usr/bin:/bin' }, timeout: 4000, stdio: 'ignore',
  })
  return !result.error && result.status === 1
}

async function probe(binary: string, flags: string[], managed: boolean, root: string, split: boolean) {
  const child = spawn('bwrap', ['--unshare-user', '--unshare-pid', '--unshare-net', '--die-with-parent',
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--tmpfs', '/home',
    '--ro-bind', binary, binary, '--dir', root + '/.codex', '--dir', root + '/workspace', '--chdir', root + '/workspace',
    ...(split ? localMounts : []), '--', ...(split ? localApp : []), binary, 'app-server', '--stdio', ...flags], {
    env: { HOME: root, CODEX_HOME: root + '/.codex', PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' },
    stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
  })
  const executor = split ? connectExecutor(child, 3, binary, root + '/workspace') : undefined
  const closed = new Promise<number | null>(resolve => child.once('close', resolve))
  const timer = setTimeout(() => child.kill('SIGKILL'), 12000)
  const methods = ['initialize', 'configRequirements/read', 'config/read', 'hooks/list', 'model/list', 'thread/list', 'thread/start']
  const results: any[] = []
  child.stdin!.on('error', () => child.kill())
  child.on('error', () => child.stdout!.destroy())
  const send = (id: number, params = {}) => child.stdin!.write(JSON.stringify({ id, method: methods[id], params }) + '\n')
  try {
    send(0, { clientInfo: { name: 'openmodelbridge', version: '1' }, capabilities: { experimentalApi: true } })
    for await (const line of createInterface({ input: child.stdout! })) {
      const msg = JSON.parse(line)
      if (msg.id === undefined) continue
      if (msg.id === 6 && results.length === 6 && msg.error) {
        if (!split && nestingDenied()) throw nested
        throw Error(conflict + 'cannot start a sandboxed thread' + (split ? ' using the separate executor.' : '.'))
      }
      if (msg.error || msg.id !== results.length || !msg.result) break
      results.push(msg.result)
      if (msg.id === 5) verifyCodex(results, binary, managed)
      if (msg.id === 6) {
        if (!msg.result.thread?.id || msg.result.thread.ephemeral !== true)
          throw Error(conflict + 'cannot verify an isolated ephemeral thread.')
        if (split && managed && msg.result.approvalPolicy !== 'untrusted')
          throw Error(conflict + 'cannot enforce native tool approvals with the managed permission hook.')
        break
      }
      if (!msg.id) child.stdin!.write('{"method":"initialized"}\n')
      send(results.length, msg.id === 5 ? { ephemeral: true, cwd: root + '/workspace' } : {})
    }
  } finally {
    // Let Bubblewrap reap the app-server before handing the session to the TUI.
    child.stdin!.end()
    await closed
    await executor
    clearTimeout(timer)
  }
  if (results.length === methods.length) {
    if (await closed !== 0) throw Error(conflict + 'app-server did not exit cleanly after verification.')
    return
  }
  throw Error('Unsupported Codex CLI. Required app-server check failed: ' + methods[results.length])
}
