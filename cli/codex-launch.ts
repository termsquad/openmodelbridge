#!/usr/bin/env node
import { existsSync, lstatSync, mkdtempSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { accountBuild } from './target.js'
import { checkLauncher, checkPairShell, dir, guard, lockFile, node } from './platform.js'
import { integrationMode } from './launcher.js'
import { json } from './runtime.js'
import { removing } from './preferences.js'
import { checkCodex, nativeCommand, protectedCodexDirectory, workspace } from './codex-linux.js'

function run() {
  process.umask(0o077)
  guard()
  if (!accountBuild || process.env.CODEX_HOME || process.env.CODEX_THREAD_ID || process.env.CLAUDECODE) throw Error()
  const release = lockFile('sessions', true)
  try {
    checkPairShell()
    checkLauncher()
    if (existsSync(removing)) throw Error()
    const registration = dir + '/codex.json'
    const stat = lstatSync(registration)
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!() || stat.mode & 0o077) throw Error()
    const { binary } = json(registration)
    if (!isAbsolute(binary) || realpathSync(binary) !== binary || lstatSync(binary).isSymbolicLink()) throw Error()
    checkCodex(binary)
    const args = process.argv.slice(2)
    const enabled = integrationMode('codex') === 'on'
    const home = process.env.HOME!
    const base = home + '/.local/share/openmodelbridge-codex'
    const native = enabled ? base + '/native' : home + '/.codex'
    if (enabled) protectedCodexDirectory(base)
    protectedCodexDirectory(native)
    const env = {
      HOME: home, TERM: process.env.TERM || 'xterm-256color', LANG: 'C.UTF-8',
      PATH: '/usr/local/bin:/usr/bin:/bin', WS_NO_BUFFER_UTIL: '1', WS_NO_UTF_8_VALIDATE: '1',
    }
    const info = ['--version', '-V', '--help', '-h'].includes(args[0]) && args.length === 1
    const login = args[0] === 'login' && (args.length === 1 ||
      (args.length === 2 && ['status', '--device-auth', '--help', '-h'].includes(args[1])))
    const safeDir = base + '/terminal'
    if (!info && (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY)) throw Error()
    if (info || login) {
      return spawnSync(binary, args, { stdio: 'inherit', cwd: native, env: { ...env, CODEX_HOME: native } }).status
    }
    workspace(binary)
    if (!enabled) {
      const command = nativeCommand(binary, native, args, false)
      return spawnSync(command[0], command.slice(1), { stdio: 'inherit', env: { ...env, CODEX_HOME: native } }).status
    }
    if (args.length) throw Error()
    protectedCodexDirectory(safeDir)
    const profile = mkdtempSync(safeDir + '/session-')
    const result = spawnSync('/usr/bin/python3', ['-I', dir + '/dist/codex-guest.py', binary, node], {
      stdio: 'inherit', env: { ...env, CODEX_HOME: profile },
    })
    return result.status
  } finally {
    release()
  }
}

if (process.argv[1]) {
  try {
    process.exitCode = run() ?? 1
  } catch {
    console.error('OpenModelBridge blocked Codex. Check the original CLI, profile and workspace. Run codex in a project directory.')
    process.exitCode = 1
  }
}
