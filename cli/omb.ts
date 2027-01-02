#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { manageProvider } from './providers.js'
import { accountBuild } from './target.js'
import { providerEntries, parseCommand, providerStatus } from './config.js'
import { syncPicker, removing } from './preferences.js'
import { checkLauncher, checkPairShell, codexGuest, guard, selectProfile, lockFile } from './platform.js'
import { control, dir, ensure, json } from './runtime.js'
import { providerMenu, slots, ask } from './install.js'
import { update } from './update.js'
import { installation, versionError } from './compatibility.js'
import { setIntegrationMode } from './launcher.js'

// The updater imports this entry point without invoking the CLI.
if (process.argv[1]) await main()

async function main() {
  const [, , command, mode] = process.argv
  const providers = command === 'providers' && (process.argv.length === 3 || process.argv.length === 5)
  const line = command === 'codex' && mode === 'status-line' && process.argv.length === 5 &&
    ['on', 'off'].includes(process.argv[4])
  const toggle = (command === 'claude' || command === 'codex') &&
    process.argv.length === 4 && (mode === 'on' || mode === 'off')
  if (
    (process.argv.length !== 2 && command !== 'update' && command !== 'unlock' && !toggle && !providers && !line) ||
    process.env.CODEX_THREAD_ID ||
    ((toggle || providers || line) && process.env.CLAUDECODE) ||
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    !process.stderr.isTTY
  ) {
    console.error('Use omb, omb providers, omb claude on|off, omb codex [status-line] on|off or omb update in a private terminal.')
    process.exit(1)
  }
  let release: (() => void) | undefined
  try {
    guard()
    if (command !== 'update') release = lockFile('sessions', true)
    if (existsSync(removing)) throw Error()
    checkPairShell()
    if (!codexGuest) {
      selectProfile()
      if (command !== 'update') checkLauncher()
    } else if (command && !providers && !line && !(toggle && command === 'codex')) throw Error()
    if (command === 'unlock') {
      if (process.argv.length !== 3 || process.env.CLAUDECODE) throw Error()
      const state = await ensure()
      const pending = state.Providers.some(p => p.Keyring && !p.Sealed)
      if (pending) console.log('Legacy keyring entries remain pending. The service cannot guarantee protected plaintext access.')
      if (pending && !state.Storage) return
      if (!state.Unlocked &&
          spawnSync(dir + '/dist/gateway', [dir, '--unlock', '0'], { stdio: 'inherit' }).status !== 0)
        throw Error()
      if (!codexGuest) await syncPicker()
      const current = await control('status')
      if (!current.Unlocked) throw Error()
      console.log('Provider credentials unlocked.')
    } else if (providers) {
      if (!codexGuest) installation()
      const state = await ensure()
      if (state.Frozen) throw Error()
      if (mode) {
        const input = mode + ' ' + process.argv[4]
        if (!providerEntries(state, slots).some(p => p.slot === parseCommand(input, state)[1])) throw Error()
        if (!await manageProvider(input, ask, control, state)) return
      }
      const current = await control(mode ? 'status' : 'catalog')
      if (current.ProtectionBlocked) console.log('Protected memory unavailable. Authenticated requests are blocked.')
      if (!codexGuest) await syncPicker()
      for (const { slot: i, name, code } of providerEntries(current, slots)) {
        const item = current.Providers[i]
        const status = providerStatus(current, i, 'Key configured')
        const storage = item.NoKey ? ' · No API key' : item.Keyring ? ' · Linux keyring' : item.Sealed ? ' · Encrypted file' : ''
        console.log(code, name, '·', status, '·', current.Available[i] ? item.Models?.length ?? 0 : 0, 'models' + storage)
      }
      console.log('Use omb providers <refresh|disable|enable|disconnect> <code>. Run omb to connect.')
    } else if (toggle || line) {
      if (!codexGuest) {
        installation()
        if (command === 'codex' && (!accountBuild || !existsSync(dir + '/codex.json'))) {
          console.error('Use npx openmodelbridge setup codex first.')
          process.exitCode = 1
          return
        }
        if (command === 'claude' && !json(dir + '/install.json').original) throw Error()
      }
      if (line) {
        const value = process.argv[4] === 'on' ? 'on' : 'off'
        setIntegrationMode('codex-status-line', value)
        console.log('Codex metrics are ' + value + '. Reopen codex to apply.')
        return
      }
      if (!toggle) throw Error()
      setIntegrationMode(command, mode)
      const original = command === 'codex' ? 'original Codex' : 'original Claude Code'
      const profile = mode === 'on' ? 'OpenModelBridge' : original
      console.log(`OpenModelBridge is ${mode}. Reopen ${command} to use the ${profile} profile.`)
    } else if (command === 'update') await update()
    else await providerMenu(await ensure())
  } catch (error) {
    // Never print control responses, terminal input or arbitrary exception details.
    console.error(error instanceof Error && error.message === versionError
      ? versionError
      : toggle || line ? 'Could not switch preferences. Check the installation and terminal environment.'
      : command === 'update'
        ? 'Update blocked. Check the installation and terminal environment.'
        : 'Could not finish provider setup. Check the gateway and provider access.')
    process.exitCode = 1
  } finally {
    release?.()
  }
}
