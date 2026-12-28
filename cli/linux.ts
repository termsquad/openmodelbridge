import {
  openSync,
  closeSync,
  accessSync,
  constants,
  chmodSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  realpathSync,
  lstatSync,
} from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { accountBuild } from './target.js'
import { homedir, networkInterfaces, userInfo } from 'node:os'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import type { Settings } from './config.js'

export const home = homedir()
export const dir = home + '/.local/share/openmodelbridge'
const previousPreview = home + '/.local/share/openccmodels'
// Keep Claude-owned history outside the removable application directory.
export const profileDir = home + '/.local/share/openmodelbridge-claude'
export const settings = profileDir + '/settings.json'
export const service = home + '/.config/systemd/user/openmodelbridge.service'
export const cli = dir + '/dist/cli.js'
export const systemctl = '/usr/bin/systemctl'
export const node = process.execPath
export const lab = false
// Only staged for a standalone Codex guest. Never set in the account package.
export const codexGuest = false
// Bound at build time to a single fresh home, never read from an environment override.
const pairHome: string = ''
export const privatePair = accountBuild || Boolean(pairHome)

function accountHome(path: string) {
  return /^\/home\/[a-zA-Z0-9._-]+$/.test(path) && userInfo().homedir === path
}
export function cleanPair(path: string, bound: string, env: NodeJS.ProcessEnv, swap: boolean) {
  return (
    !swap &&
    (accountBuild ? accountHome(path) : /^\/tmp\/omb\.[a-zA-Z0-9]+\/home$/.test(path) && path === bound) &&
    !Object.keys(env).some((k) => {
      // Setup checks the new launcher with the dedicated profile already selected.
      if (k === 'CLAUDE_CONFIG_DIR' && env[k] === profileDir) return false
      return /^(ANTHROPIC_|CLAUDE_CONFIG_DIR$|CLAUDE_CODE_(USE_|OAUTH|CLIENT_)|CLAUDE_AUTH_|NODE_EXTRA_CA_CERTS$)/.test(
        k,
      )
    })
  )
}

function unsafeSwap() {
  const rows = readFileSync('/proc/swaps', 'utf8').trim().split('\n')
  if (rows.length === 1 && rows[0].trim().split(/\s+/).join(' ') === 'Filename Type Size Used Priority')
    return false
  if (!accountBuild) return true
  const gateway = fileURLToPath(new URL('./gateway', import.meta.url))
  return spawnSync(gateway, ['--check-memory'], { stdio: 'ignore', timeout: 3000 }).status !== 0
}

export function checkPairShell() {
  if (privatePair && !cleanPair(home, pairHome, process.env, unsafeSwap()))
    throw Error('Activation blocked. Use the dedicated profile, no inherited provider settings and no disk-backed or unverified swap.')
}

const runtime = '/run/user/' + process.getuid?.()
export function guard() {
  // Only the gateway's keyring helpers reconstruct the standard bus address.
  if (accountBuild) {
    const { XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } = process.env
    if ((XDG_RUNTIME_DIR && XDG_RUNTIME_DIR !== runtime) ||
        (DBUS_SESSION_BUS_ADDRESS && DBUS_SESSION_BUS_ADDRESS !== 'unix:path=' + runtime + '/bus'))
      throw Error('Activation blocked. Unsupported desktop session address.')
    delete process.env.DBUS_SESSION_BUS_ADDRESS
    delete process.env.XDG_RUNTIME_DIR
  }
  if (
    (!lab && !privatePair) ||
    (privatePair && (lab || realpathSync(home) !== home)) ||
    (accountBuild ? !accountHome(home) : privatePair && home !== pairHome) ||
    process.env.DBUS_SESSION_BUS_ADDRESS ||
    process.env.XDG_RUNTIME_DIR ||
    process.getuid?.() === 0 ||
    (!accountBuild && !/^\/tmp\/omb\.[a-zA-Z0-9]+\/home$/.test(home)) ||
    (lab && Object.keys(networkInterfaces()).join() !== 'lo')
  ) {
    throw Error('Activation blocked. Use an isolated, unprivileged Linux account without a desktop session bus or runtime directory.')
  }
}

// Run before invoking the CLI or loading the session SDK. Never export to the shell.
export function selectProfile(create = false) {
  const marker = profileDir + '/.openmodelbridge-profile'
  if (create && !lstatSync(profileDir, { throwIfNoEntry: false })) {
    mkdirSync(home + '/.local/share', { recursive: true, mode: 0o700 })
    if (realpathSync(home + '/.local/share') !== home + '/.local/share') throw Error()
    mkdirSync(profileDir, { mode: 0o700 })
    writeFileSync(marker, '1\n', { flag: 'wx', mode: 0o600 })
  }
  const stat = lstatSync(profileDir, { throwIfNoEntry: false })
  if (
    !stat?.isDirectory() ||
    stat.uid !== process.getuid!() ||
    stat.mode & 0o077 ||
    realpathSync(profileDir) !== profileDir ||
    !lstatSync(marker, { throwIfNoEntry: false })?.isFile() ||
    lstatSync(settings, { throwIfNoEntry: false })?.isSymbolicLink()
  )
    throw Error('Existing or missing Claude profile. Setup stopped.')
  process.env.CLAUDE_CONFIG_DIR = profileDir
}

export function run(bin: string, ...args: string[]) {
  return execFileSync(bin, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20000,
  }).trim()
}

export function checkPlatform() {
  if (lstatSync(previousPreview + '/install.json', { throwIfNoEntry: false }))
    throw Error('Existing preview detected. Uninstall it with its original package before setup.')
  try {
    run('/usr/bin/flock', '--version')
    run('/bin/bash', '-p', '-c', 'mapfile -d "" -t args </dev/null')
    run('bwrap', '--unshare-user', '--unshare-pid', '--unshare-net', '--ro-bind', '/', '/', '--', '/usr/bin/true')
    run('socat', '-V')
    run('openssl', 'version')
  } catch {
    throw Error('Activation blocked. Check Bash, flock, Bubblewrap, unprivileged namespaces, socat and OpenSSL.')
  }
}
export function checkCredentialMemory() {
  if (unsafeSwap()) throw Error('Credentials require no swap or verified RAM-only zram.')
}
export function profile(before: Settings) {
  const identity = [
    dir,
    profileDir,
    previousPreview + '-claude',
    home + '/.claude',
    home + '/.codex',
    home + '/.local/share/openmodelbridge-codex',
    home + '/.local/share/keyrings',
    home + '/.config/systemd/user',
    runtime,
  ]
  const protectedFiles = [bin + '/claude', bin + '/omb', home + '/.claude.json', home + '/.bashrc', home + '/.zshrc']
  const locked = [...identity, ...protectedFiles, '.claude', home + '/.local/share/claude']
  if (privatePair) {
    locked.push(home + '/.local/bin', home + '/.npm')
    if (!accountBuild) {
      for (const name of ['admin', 'original', 'tools', 'node_modules', 'src'])
        locked.push(join(home, '..', name))
    }
  }
  const hook = (op: string) => [
    { hooks: [{ type: 'command', command: node + ' ' + cli + ' ' + op }] },
  ]
  return {
    ...(privatePair ? { forceLoginMethod: 'claudeai', model: 'claude-sonnet-5-6' } : {}),
    env: {
      ANTHROPIC_BASE_URL: 'https://127.0.0.1:19003',
      NODE_EXTRA_CA_CERTS: dir + '/service.crt',
      CLAUDE_CODE_CLIENT_CERT: dir + '/client.crt',
      CLAUDE_CODE_CLIENT_KEY: dir + '/client.key',
    },
    permissions: {
      ...before.permissions,
      deny: [
        ...(before.permissions?.deny ?? []),
        ...identity.map((p) => 'Read(/' + p + '/**)'),
        'Read(/' + home + '/.claude.json)',
        ...locked.map((p) => 'Edit(/' + p + '/**)'),
        'Edit(**/.claude/**)',
        ...protectedFiles.map((p) => 'Edit(/' + p + ')'),
      ],
    },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      enableWeakerNetworkIsolation: false,
      enableWeakerNestedSandbox: false,
      allowNestedUserNamespaces: false,
      autoAllowBashIfSandboxed: false,
      filesystem: { denyRead: [...identity, home + '/.claude.json'], denyWrite: locked },
      network: {
        allowedDomains: [],
        allowAllUnixSockets: false,
        allowLocalBinding: false,
        strictAllowlist: true,
      },
    },
    hooks: {
      SessionStart: hook('start'),
      PreModelSwitch: hook('prepare'),
      PostModelSwitch: hook('selection'),
    },
  }
}

export function provisionService() {
  if (
    lab ||
    privatePair ||
    !existsSync(systemctl) ||
    spawnSync(systemctl, ['--user', 'show-environment'], { stdio: 'ignore' }).status !== 0
  )
    return false
  mkdirSync(home + '/.config/systemd/user', { recursive: true })
  const unit = [
    '[Unit]',
    'Description=OpenModelBridge',
    '[Service]',
    'ExecStart=' + dir + '/dist/gateway ' + dir,
    'Restart=on-failure',
    'LimitCORE=0',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
  writeFileSync(service, unit, { flag: 'wx', mode: 0o600 })
  run(systemctl, '--user', 'daemon-reload')
  run(systemctl, '--user', 'enable', '--now', 'openmodelbridge.service')
  return true
}

export function startGateway(managed: boolean) {
  if (managed) run(systemctl, '--user', 'start', 'openmodelbridge.service')
  else {
    const child = spawn(dir + '/dist/gateway', [dir, ...(codexGuest ? ['--codex-guest'] : [])], {
      detached: true,
      cwd: dir,
      stdio: 'ignore',
      env: {
        HOME: home,
        PATH: '/usr/bin:/bin',
      },
    })
    child.unref()
  }
}
export function stopGateway(managed: boolean, pid: number) {
  if (managed) {
    run(systemctl, '--user', 'disable', '--now', 'openmodelbridge.service')
    rmSync(service)
    run(systemctl, '--user', 'daemon-reload')
  } else process.kill(pid, 'SIGTERM')
}

const bin = home + '/.local/bin'
const entry = dir + '/dist/launch.js'
const codexEntry = dir + '/dist/codex-launch.js'
const menu = dir + '/dist/omb.js'
const shellFile = dir + '/shell.json'
const block = '\n# OpenModelBridge PATH\nexport PATH="$HOME/.local/share/openmodelbridge/bin:$PATH"\n'

function commandDir(client = 'omb') {
  if (!existsSync(shellFile)) return bin
  const { only } = JSON.parse(readFileSync(shellFile, 'utf8'))
  return !only || only === client ? dir + '/bin' : bin
}
export function launcherPath() {
  return commandDir('claude') + '/claude'
}

function shellPath(file: string) {
  if (file !== home + '/.bashrc' && file !== home + '/.zshrc')
    throw Error('Unsupported platform. Use Bash or Zsh with the default startup file.')
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!() || stat.mode & 0o022))
    throw Error('Existing shell configuration cannot be edited safely.')
  return stat
}

// Replace only the exact block we own. Preserve other edits and file mode.
function editPath(file: string, operation: 'add' | 'check' | 'remove', created = false, only?: string) {
  const stat = shellPath(file)
  const current = stat ? readFileSync(file, 'utf8') : ''
  if (current.includes('\uFFFD') || current.includes('\0')) throw Error('Existing shell file is not UTF-8.')
  if (operation === 'add') {
    if (only && existsSync(shellFile)) {
      const saved = JSON.parse(readFileSync(shellFile, 'utf8'))
      if (saved.only !== only || saved.file !== file) throw Error('Configuration changed. Check PATH.')
      if (current.split(block).length === 2) return
    } else {
      if (current.includes('# OpenModelBridge PATH')) throw Error('Existing OpenModelBridge PATH entry.')
      writeFileSync(shellFile, JSON.stringify({ file, created: !stat, only }), { flag: 'wx', mode: 0o600 })
    }
    if (current.includes('# OpenModelBridge PATH')) throw Error('Configuration changed. Check PATH.')
  } else {
    if (current.split(block).length !== 2) throw Error('Configuration changed. Check the OpenModelBridge PATH entry.')
    if (operation === 'check') return
  }
  const next = operation === 'add' ? current + block : current.replace(block, '')
  if (created && !next) return rmSync(file)
  const tmp = file + '.openmodelbridge-' + process.pid
  writeFileSync(tmp, next, { flag: 'wx', mode: 0o600 })
  try {
    if (stat) chmodSync(tmp, stat.mode & 0o777)
    renameSync(tmp, file)
  } finally {
    rmSync(tmp, { force: true })
  }
}

export function originalCLI(installed?: string, client: 'claude' | 'codex' = 'claude', adding = false) {
  if (client === 'claude' && (existsSync('/etc/claude-code') ||
      existsSync('.claude/settings.json') || existsSync('.claude/settings.local.json')))
    throw Error('Existing policy or project settings require review.')
  if (typeof process.execve !== 'function')
    throw Error('Unsupported platform. Node with execve is required.')
  if (accountBuild && !/^[a-zA-Z0-9_./+-]+$/.test(node))
    throw Error('Unsupported platform. Node needs a simple absolute path for Claude hooks.')
  if (installed) {
    checkLauncher()
    if (!isAbsolute(installed) || realpathSync(installed) === entry) throw Error()
    return { original: installed }
  }
  // Never chain two launchers or share a listener with the earlier preview.
  if (!adding && lstatSync(bin + '/omb', { throwIfNoEntry: false }))
    throw Error('Existing omb in ~/.local/bin. Setup stopped.')
  let free = false
  for (const path of (process.env.PATH ?? '').split(':')) {
    const candidate = join(path, client)
    if (candidate === bin + '/' + client && (!adding || commandDir() === bin)) {
      if (!lstatSync(candidate, { throwIfNoEntry: false })) {
        free = true
        continue
      }
      if (!accountBuild) throw Error('Existing claude in ~/.local/bin. Setup stopped.')
    }
    if (!existsSync(candidate)) continue
    try {
      accessSync(candidate, constants.X_OK)
    } catch {
      continue
    }
    if (!isAbsolute(path) || realpathSync(candidate).startsWith(dir + '/')) break
    if (free || (adding && commandDir() !== bin)) return { original: candidate }
    if (!accountBuild) break
    const shell = process.env.SHELL || userInfo().shell
    const file = shell?.endsWith('/bash') ? home + '/.bashrc'
      : shell?.endsWith('/zsh') && !process.env.ZDOTDIR ? home + '/.zshrc' : ''
    shellPath(file)
    return { original: candidate, file }
  }
  throw Error('Unsupported platform. Install ' + (client === 'codex' ? 'Codex' : 'Claude Code') + ' and put its executable on PATH.')
}

export function linkClient(client: 'claude' | 'codex', preflight = false, file?: string) {
  const script = client === 'codex' ? codexEntry : entry
  const path = (file ? dir + '/bin' : commandDir(client)) + '/' + client
  if (file) {
    // A native CLI may have been installed in ~/.local/bin after setup.
    // Shadow only that command and retain the other launcher's original path.
    if (preflight && existsSync(file) && readFileSync(file, 'utf8').includes('# OpenModelBridge PATH'))
      throw Error('Existing OpenModelBridge PATH entry.')
    if (!preflight) prepareCommandDirectory(dir + '/bin')
  }
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && (preflight || !stat.isSymbolicLink() || readlinkSync(path) !== script))
    throw Error('Configuration changed. Launcher path is in use.')
  if (preflight) return
  // Recovery may find our link already in place. Only expose it on PATH
  // after verifying it or creating it without replacing an existing entry.
  if (!stat) symlinkSync(script, path)
  if (file) editPath(file, 'add', false, client)
}

function prepareCommandDirectory(target: string) {
  mkdirSync(target, { recursive: true, mode: 0o700 })
  if (realpathSync(target) !== target || lstatSync(target).uid !== process.getuid!() ||
      lstatSync(target).mode & 0o022) throw Error()
}
export function installLauncher(file?: string, client: 'claude' | 'codex' = 'claude') {
  const target = file ? dir + '/bin' : bin
  prepareCommandDirectory(target)
  for (const script of [entry, menu, ...(accountBuild ? [codexEntry] : [])]) {
    const js = readFileSync(script, 'utf8').replace('#!/usr/bin/env node', '#!' + node)
    writeFileSync(script, js)
    chmodSync(script, 0o700)
  }
  symlinkSync(client === 'codex' ? codexEntry : entry, target + '/' + client)
  try {
    symlinkSync(menu, target + '/omb')
    if (file) editPath(file, 'add')
  } catch (error) {
    if (lstatSync(target + '/omb', { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(target + '/omb') === menu)
      rmSync(target + '/omb')
    rmSync(target + '/' + client)
    throw error
  }
}
function launcherLinks() {
  const paths = [[commandDir() + '/omb', menu]]
  if (JSON.parse(readFileSync(dir + '/install.json', 'utf8')).original) paths.push([launcherPath(), entry])
  if (existsSync(dir + '/codex.json')) paths.push([commandDir('codex') + '/codex', codexEntry])
  return paths
}
export function checkLauncher(recovering = false) {
  if (!recovering && existsSync(dir + '/adding.json'))
    throw Error('Configuration changed. Run setup again to complete the installation.')
  if (launcherLinks().some(([path, target]) => readlinkSync(path) !== target))
    throw Error('Configuration changed. Launcher replacement detected.')
  if (existsSync(shellFile)) editPath(JSON.parse(readFileSync(shellFile, 'utf8')).file, 'check')
}
export function removeLauncher(resuming = false) {
  if (!resuming) checkLauncher()
  const links = launcherLinks()
  for (const [path, target] of links) {
    if (lstatSync(path, { throwIfNoEntry: false }) && readlinkSync(path) !== target)
      throw Error('Configuration changed. Launcher replacement detected.')
  }
  if (existsSync(shellFile)) {
    const { file, created } = JSON.parse(readFileSync(shellFile, 'utf8'))
    if (shellPath(file) && readFileSync(file, 'utf8').includes('# OpenModelBridge PATH'))
      editPath(file, 'remove', created)
  }
  for (const [path] of links) rmSync(path, { force: true })
}
// Node closes non-stdio descriptors on execve. Keep the same flock in Bash
// while Node validates the installation, then replace Bash with Claude.
export function execLocked(args: string[]) {
  const script = [
    'set -e',
    'mapfile -d "" -t command < <("$@")',
    'wait "$!"',
    '(( ${#command[@]} >= 2 ))',
    'if [[ -n ${command[0]} ]]; then export CLAUDE_CONFIG_DIR="${command[0]}"; fi',
    'exec -- "${command[@]:1}"',
  ].join('\n')
  const preflight = 'const [entry, ...args] = process.argv.splice(1); await (await import(entry)).main(args)'
  const argv = ['/usr/bin/flock', '-s', '-n', '-F', dir + '/sessions.lock',
    '/bin/bash', '-p', '-c', script, 'claude', node, '--input-type=module', '-e', preflight, '--', entry, ...args]
  process.execve!(argv[0], argv, process.env as Record<string, string>)
}

export function launchCommand(original: string, args: string[]) {
  accessSync(original, constants.X_OK)
  if (!isAbsolute(original) || realpathSync(original) === entry) throw Error()
  // Only NUL-delimited data crosses the pipe. Never interpret arguments as shell code.
  process.stdout.write([process.env.CLAUDE_CONFIG_DIR ?? '', original, ...args, ''].join('\0'))
}

// flock operates on the open file description. The parent keeps its copy
// across async work and the kernel releases it even on abrupt termination.
export function lockFile(name: 'preferences' | 'sessions' | 'retire' | `codex-${string}`, shared = false) {
  // The profile outlives installation and removal, including the final rmdir.
  const fd = name === 'retire'
    ? openSync(profileDir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    : openSync(dir + '/' + name + '.lock', constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
  const wait = name === 'preferences' ? ['-w', '15'] : ['-n']
  const result = spawnSync('/usr/bin/flock', [shared ? '-s' : '-x', ...wait, '3'],
    { stdio: ['ignore', 'ignore', 'ignore', fd] })
  if (result.status !== 0) {
    closeSync(fd)
    throw Error(name === 'sessions' ? 'Close all Claude sessions and Codex terminals, then retry.'
      : 'Configuration changed. Another operation is in progress.')
  }
  return Object.assign(() => closeSync(fd), { fd })
}
