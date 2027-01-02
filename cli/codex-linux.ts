import { execFileSync, spawn } from 'node:child_process'
import { accessSync, constants, existsSync, globSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync } from 'node:fs'
import { createServer, Server } from 'node:net'
import { dirname, join, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codexVersion } from './codex.js'
import { relayCodex } from './codex-relay.js'
import type { CodexPicker } from './codex-picker.js'
import { checkPairShell, codexGuest, dir, guard, home, lab, privatePair, run } from './linux.js'
import { accountBuild } from './target.js'

const namespace = () => readlinkSync('/proc/self/ns/net')
const helper = fileURLToPath(import.meta.url)
const privateProbe = codexGuest && privatePair && !accountBuild
// Minimal images may have no /run/user mount point under the read-only root.
const hiddenRuntime = existsSync('/run/user') ? '/run/user' : '/run'

export function protectedCodexDirectory(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.uid !== process.getuid!() || stat.mode & 0o077 ||
      realpathSync(path) !== path) throw Error('Existing Codex profile is unsafe.')
}

export function checkCodex(binary: string) {
  if (/^\/(?:var\/)?tmp\//.test(binary))
    throw Error('Activation blocked. Install Codex outside temporary directories.')
  if (existsSync('/etc/codex') || !isAbsolute(binary) || realpathSync(binary) !== binary ||
      !lstatSync(binary).isFile() || lstatSync(binary).mode & 0o022 || binary.startsWith(dir + '/'))
    throw Error('Activation blocked. Check the original Codex executable and managed policies.')
  const tmp = mkdtempSync('/tmp/omb-version-')
  try {
    codexVersion(execFileSync(binary, ['--version'], { encoding: 'utf8', timeout: 10000,
      env: { HOME: tmp, PATH: '/usr/local/bin:/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'] }).trim())
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

export function codexBinary(command: string) {
  let binary = realpathSync(command)
  if (binary.endsWith('/bin/codex.js')) {
    const root = dirname(dirname(binary))
    const vendor = 'vendor/x86_64-unknown-linux-musl/bin/codex'
    const installed = [join(root, vendor), join(root, '../codex-linux-x64', vendor),
      join(root, 'node_modules/@openai/codex-linux-x64', vendor)].find(existsSync)
    if (!installed) throw Error('Activation blocked. Cannot find the native Codex binary.')
    binary = realpathSync(installed)
  }
  checkCodex(binary)
  try { run('/usr/bin/python3', '--version') }
  catch { throw Error('Unsupported platform. Codex requires Python 3 at /usr/bin/python3.') }
  return binary
}

export function workspace(binary: string) {
  const cwd = process.cwd()
  const privatePaths = [dir, home + '/.codex', home + '/.claude', home + '/.local/share/openmodelbridge-claude',
    home + '/.local/share/openmodelbridge-codex', home + '/.local/share/keyrings', home + '/.local/bin', binary]
  if (realpathSync(cwd) !== cwd || !cwd.startsWith(home + '/') ||
      privatePaths.some(p => p === cwd || p.startsWith(cwd + '/') || cwd.startsWith(p + '/')) ||
      lstatSync(cwd + '/.codex', { throwIfNoEntry: false })) throw Error('Unsafe Codex workspace.')
}

// The official npm distribution bundles this executable alongside Codex.
// Mount that file alone when the package lives under the hidden home.
function codeModeMount(binary: string) {
  const helper = join(dirname(binary), 'codex-code-mode-host')
  const stat = lstatSync(helper, { throwIfNoEntry: false })
  if (!stat) return []
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(helper) !== helper ||
      stat.uid !== lstatSync(binary).uid || stat.mode & 0o022 || !(stat.mode & 0o111))
    throw Error('Unsafe Codex Code Mode host.')
  return ['--ro-bind', helper, helper]
}

// Expose the selected profile to Codex without mounting the rest of the user's home.
export function nativeCommand(binary: string, profile: string, args: string[], server: boolean) {
  const cwd = process.cwd()
  if (accountBuild) workspace(binary)
  if (!server && args.some(a => /^(-c|--config|-C|--cd|-s|--sandbox|--dangerously|--yolo|--profile|-p|--remote|--add-dir|--enable)/.test(a)))
    throw Error('Unsafe native argument.')
  return ['bwrap', '--unshare-user', '--unshare-pid', '--die-with-parent',
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--tmpfs', '/var/tmp',
    '--tmpfs', hiddenRuntime, '--tmpfs', '/home', '--bind', profile, profile, '--ro-bind', binary, binary, ...codeModeMount(binary),
    '--bind', cwd, cwd, '--chdir', cwd,
    '--', binary, ...args, '-c', 'features.hooks=false', '-c', 'features.plugins=false',
    '-c', 'features.skip_host_skill_discovery=true',
    '-c', 'default_permissions="omb-workspace"', '-c', 'permissions.omb-workspace.extends=":workspace"',
    '-c', 'permissions.omb-workspace.filesystem={":root"="deny",":minimal"="read",":tmpdir"="deny",":slash_tmp"="deny",' +
      JSON.stringify(binary) + '="read"}',
    '-c', 'permissions.omb-workspace.network.enabled=false',
    ...(server ? ['-c', 'model_provider="openai"', '-c', 'check_for_update_on_startup=false'] : [])]
}

// A fork can reference earlier ancestors. Resolve only IDs verified by
// the supervisor at each handoff. Never mount the native profile.
export function approvedRollout(root: string, id: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw Error('Invalid thread ID.')
  const suffix = '-' + id + '.jsonl'
  const matches = globSync('????/??/??/rollout-*' + suffix, { cwd: root })
  const timestamp = /^\d{4}\/\d\d\/\d\d\/rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d$/
  if (matches.length !== 1 || !timestamp.test(matches[0].slice(0, -suffix.length)))
    throw Error('Missing or ambiguous thread history.')
  const source = root + '/' + matches[0]
  const stat = lstatSync(source)
  if (realpathSync(source) !== source || !stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!())
    throw Error('Unsafe thread history.')
  return matches[0]
}

export function externalServer(binary: string, picker: Pick<CodexPicker, 'externalThread'> & Partial<Pick<CodexPicker, 'externalResume'>>) {
  guard()
  checkPairShell()
  const profile = accountBuild ? process.env.CODEX_HOME! : home + '/.local/share/openmodelbridge-codex'
  const cwd = process.cwd()
  if (accountBuild) {
    workspace(binary)
    if (dirname(profile) !== home + '/.local/share/openmodelbridge-codex/terminal') throw Error('Invalid terminal profile.')
  }
  if ((!lab && ((!privateProbe && !accountBuild) || picker.externalResume)) || realpathSync(binary) !== binary || realpathSync(profile) !== profile ||
      process.env.CODEX_HOME !== profile || cwd === '/' || (!accountBuild && cwd.startsWith(home + '/')) ||
      home.startsWith(cwd + '/') || cwd === home) throw Error('Invalid external profile.')
  if (lstatSync(profile + '/auth.json', { throwIfNoEntry: false })) throw Error('External profile has credentials.')
  codexVersion(run(binary, '--version'))
  const history: string[] = []
  const resume = picker.externalResume
  const chain = resume ? [resume.id, resume.parent, ...resume.ancestors ?? []] : []
  // Codex records absolute rollout paths. Inside the namespace the original
  // path points to the external profile, never to the native profile.
  const target = resume ? home + '/.local/share/openmodelbridge-codex-native' : profile
  if (resume) {
    const root = target + '/sessions'
    const index = home + '/.local/share/codex-conversation'
    const stat = lstatSync(index)
    if (!stat.isDirectory() || stat.uid !== process.getuid!() || stat.mode & 0o077 ||
        realpathSync(index) !== index) throw Error('Unsafe conversation index.')
    history.push('--bind', index, index, '--tmpfs', root)
    for (const id of chain) {
      const source = root + '/' + approvedRollout(root, id)
      history.push(id === resume.id ? '--bind' : '--ro-bind', source, source)
    }
  }
  const child = spawn('bwrap', [
    '--unshare-user', '--unshare-net', '--unshare-pid', '--die-with-parent',
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
    '--tmpfs', '/tmp', '--tmpfs', '/var/tmp', '--tmpfs', hiddenRuntime, '--tmpfs', home,
    ...(privateProbe || accountBuild ? ['--tmpfs', '/home', '--ro-bind', dirname(helper), dirname(helper),
      '--ro-bind', binary, binary, '--ro-bind', process.execPath, process.execPath] : []),
    '--bind', profile, profile, ...(resume ? ['--bind', profile, target] : []),
    ...history, '--bind', cwd, cwd, '--chdir', cwd,
    '--', process.execPath, helper, binary, namespace(), ...chain,
  ], {
    env: { HOME: home, CODEX_HOME: target, PATH: '/usr/local/bin:/usr/bin:/bin',
      LANG: 'C.UTF-8', TMPDIR: '/var/tmp', TERM: 'xterm-256color' },
    stdio: ['pipe', 'pipe', 'ignore', 'ipc'],
  })
  const timer = setTimeout(() => child.kill(), 8000)
  child.once('message', (message, handle) => {
    if (message !== 'listener' || !(handle instanceof Server)) return child.kill()
    const close = relayCodex(handle, picker)
    child.once('exit', close)
    clearTimeout(timer)
    child.send('ready')
  })
  child.once('exit', () => clearTimeout(timer))
  return child
}

// Transfer the bound socket over inherited IPC, never a path, secret or port
// on the host network. No connection is accepted until the parent is ready.
if (process.argv[1] === helper) {
  const chain = process.argv.slice(4)
  if ((!lab && ((!privateProbe && !accountBuild) || chain.length)) || !process.send || chain.length === 1 || namespace() === process.argv[3])
    process.exit(1)
  guard()
  checkPairShell()
  const profile = process.env.CODEX_HOME!
  for (const path of [accountBuild ? dir + '/install.json' : dir, dir + '/identity', dir + '/credentials.enc',
    dir + '/client.key', dir + '/control.key',
    home + '/.codex', home + '/.local/share/openmodelbridge-codex/native', profile + '/auth.json'])
    if (lstatSync(path, { throwIfNoEntry: false })) process.exit(1)
  if (chain.length) {
    const root = profile + '/sessions'
    if (globSync('**/*.jsonl', { cwd: root }).length !== chain.length) process.exit(1)
    accessSync(root + '/' + approvedRollout(root, chain[0]), constants.W_OK)
    for (const id of chain.slice(1)) {
      const parent = root + '/' + approvedRollout(root, id)
      accessSync(parent, constants.R_OK)
      try {
        accessSync(parent, constants.W_OK)
        process.exit(1)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EROFS') throw error
      }
    }
  }
  const listener = createServer(socket => socket.destroy())
  listener.listen(19011, '127.0.0.1', () => process.send!('listener', listener))
  process.once('message', message => {
    if (message !== 'ready') process.exit(1)
    listener.close(() => {
      process.disconnect!()
      const binary = process.argv[2]
      process.execve!(binary, [binary, 'app-server', '--stdio'], process.env as Record<string, string>)
    })
  })
}
