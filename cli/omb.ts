#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { manageProvider } from './providers.js'
import { codexBlocked } from './codex.js'
import { names, codes, parseCommand } from './config.js'
import { syncPicker, removing } from './preferences.js'
import { checkLauncher, checkPairShell, codexGuest, guard, selectProfile, lockFile } from './platform.js'
import { control, ensure } from './runtime.js'
import { providerMenu, slots, ask } from './install.js'
import { update } from './update.js'
import { installation, versionError } from './compatibility.js'
import { setClaudeMode } from './launcher.js'

// The updater imports this entry point without invoking the CLI.
if (process.argv[1]) await main()

async function main() {
  const [, , command, mode] = process.argv
  const providers = command === 'providers' && (process.argv.length === 3 || process.argv.length === 5)
  if (command === 'codex') {
    console.error(codexBlocked)
    process.exitCode = 1
    return
  }
  const toggle = command === 'claude' && process.argv.length === 4 && (mode === 'on' || mode === 'off')
  if (
    (process.argv.length !== 2 && command !== 'update' && !toggle && !providers) ||
    process.env.CODEX_THREAD_ID ||
    ((toggle || providers) && process.env.CLAUDECODE) ||
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    !process.stderr.isTTY
  ) {
    console.error('Use omb, omb providers, omb claude on, omb claude off or omb update in a private terminal.')
    process.exit(1)
  }
  let release: (() => void) | undefined
  try {
    guard()
    if (command !== 'update') release = lockFile('sessions', true)
    if (existsSync(removing)) throw Error()
    checkPairShell()
    if (!codexGuest) selectProfile()
    else if (command && !providers) throw Error()
    if (providers) {
      if (!codexGuest) installation()
      const state = await ensure()
      if (state.Frozen) throw Error()
      if (mode) {
        const input = mode + ' ' + process.argv[4]
        if (!slots.includes(parseCommand(input)[1])) throw Error()
        if (!await manageProvider(input, ask, control)) return
      }
      const current = await control(mode ? 'status' : 'catalog')
      if (!codexGuest) await syncPicker()
      for (const i of slots) {
        const item = current.Providers[i]
        const status = item.Disabled ? 'Disabled' : current.Available[i] ? 'Key configured' : 'Not connected'
        console.log(codes[i], names[i], '·', status, '·', current.Available[i] ? item.Models?.length ?? 0 : 0, 'models')
      }
      console.log('Use omb providers <refresh|disable|enable|disconnect> <code>. Run omb to connect.')
    } else if (toggle) {
      installation()
      checkLauncher()
      setClaudeMode(mode)
      const profile = mode === 'on' ? 'OpenModelBridge' : 'original Claude Code'
      console.log(`OpenModelBridge is ${mode}. Reopen claude to use the ${profile} profile.`)
    } else if (command === 'update') await update()
    else await providerMenu(await ensure())
  } catch (error) {
    // Never print control responses, terminal input or arbitrary exception details.
    console.error(error instanceof Error && error.message === versionError
      ? versionError
      : toggle ? 'Could not switch Claude Code profiles. Check the installation and terminal environment.'
      : command === 'update'
        ? 'Update blocked. Check the installation and terminal environment.'
        : 'Could not finish provider setup. Check the gateway and provider access.')
    process.exitCode = 1
  } finally {
    release?.()
  }
}
