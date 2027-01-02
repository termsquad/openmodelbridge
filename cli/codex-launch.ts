#!/usr/bin/env node
import { existsSync, lstatSync, mkdtempSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { accountBuild } from './target.js'
import { checkLauncher, checkPairShell, dir, guard, lockFile, node } from './platform.js'
import { integrationMode } from './launcher.js'
import { resumeRecord } from './codex-resume.js'
import { destination } from './codex-picker.js'
import { control, json } from './runtime.js'
import { removing } from './preferences.js'
import { checkCodex, nativeCommand, protectedCodexDirectory, workspace } from './codex-linux.js'

async function run() {
  process.umask(0o077)
  guard()
  if (!accountBuild || process.env.CODEX_HOME || process.env.CODEX_THREAD_ID || process.env.CLAUDECODE) throw Error()
  const release = lockFile('sessions', true)
  let releaseThread: ReturnType<typeof lockFile> | undefined
  try {
    checkPairShell()
    checkLauncher()
    if (existsSync(removing)) throw Error()
    const registration = dir + '/codex.json'
    const stat = lstatSync(registration)
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!() || stat.mode & 0o077) throw Error()
    const { binary } = json(registration)
    if (!isAbsolute(binary) || realpathSync(binary) !== binary || lstatSync(binary).isSymbolicLink()) throw Error()
    const split = await checkCodex(binary)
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
      return spawnSync(binary, args, { stdio: ['inherit', 'inherit', 'inherit', release.fd],
        cwd: native, env: { ...env, CODEX_HOME: native } }).status
    }
    workspace(binary)
    if (!enabled) {
      const command = nativeCommand(binary, native, args, false)
      if (!split) return spawnSync(command[0], command.slice(1), { stdio: ['inherit', 'inherit', 'inherit', release.fd],
        env: { ...env, CODEX_HOME: native } }).status
    }
    let resume: string[] = []
    if (enabled && args.length) {
      if (args.length !== 2 || args[0] !== 'resume') throw Error()
      try {
        const { id } = resumeRecord(args[1])
        releaseThread = lockFile(`codex-${id}`)
        const { external } = resumeRecord(id)
        if (external) {
          const { ask } = await import('./install.js')
          const state = await control('status').catch(() => undefined)
          const from = destination(external.model, new Set(), state)
          if (await ask(`Resume in ChatGPT and share the remaining messages and tool results from ${from}? [yes/no] `) !== 'yes')
            return 0
        }
        resume = [id]
      } catch {
        console.error('Cannot resume here. Check the project and close any terminal using this conversation.')
        return 1
      }
    }
    if (!enabled) protectedCodexDirectory(base)
    protectedCodexDirectory(safeDir)
    const profile = mkdtempSync(safeDir + '/session-')
    // Inherit the same open file descriptions, without a gap for reacquisition.
    const locks = releaseThread ? [release.fd, releaseThread.fd] : [release.fd]
    const result = spawnSync('/usr/bin/python3', ['-I', dir + '/dist/codex-guest.py', enabled ? '--locked' : '--locked-off', binary, node, ...(enabled ? resume : args)], {
      stdio: ['inherit', 'inherit', 'inherit', ...locks], env: { ...env, OMB_CODEX_SPLIT: split ? '1' : '0', CODEX_HOME: profile },
    })
    return result.status
  } finally {
    releaseThread?.()
    release()
  }
}

if (process.argv[1]) {
  try {
    process.exitCode = (await run()) ?? 1
  } catch (error) {
    console.error(error instanceof Error && /^(Activation blocked|Unsupported Codex)/.test(error.message)
      ? error.message : 'OpenModelBridge blocked Codex. Check the original CLI, profile and workspace. Run codex in a project directory.')
    process.exitCode = 1
  }
}
