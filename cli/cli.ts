#!/usr/bin/env node
import { privatePair, profileDir, selectProfile } from './platform.js'
import { existsSync, readFileSync } from 'node:fs'
import { type Speed, providerEntries, parseCommand, providerStatus, render } from './config.js'
import { control, dir, ensure, guard } from './runtime.js'
import { setup, slots } from './install.js'
import { line, syncPicker, removing } from './preferences.js'
import { notice } from './update.js'
async function main() {
  process.umask(0o077)
  const [, , op, args = ''] = process.argv
  if (op === '--version' || op === '-v') {
    console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
    return
  }
  if (!op || op === '--help' || op === '-h') {
    console.log('OpenModelBridge\n  npx openmodelbridge setup\n    Detect Claude Code and Codex CLI. Choose one or both and connect providers once.\n  npx openmodelbridge setup claude\n  npx openmodelbridge setup codex\n  omb\n  omb providers\n  omb unlock\n  omb claude off\n  omb claude on\n  omb codex off\n  omb codex on\n  omb update\n  npx openmodelbridge uninstall')
    return
  }
  if (op === 'setup' && process.argv.length > 3 &&
      !(process.argv.length === 4 && (args === 'claude' || args === 'codex'))) {
    console.error('Use npx openmodelbridge setup [claude|codex].')
    process.exitCode = 1
    return
  }
  guard()
  if (existsSync(removing) && op !== 'uninstall') throw Error('Removal pending. Run uninstall to finish.')
  if (op !== 'setup' && op !== 'uninstall' && existsSync(dir + '/install.json')) selectProfile()
  switch (op) {
    case 'update':
      if (!existsSync(dir + '/install.json')) throw Error('Run setup first.')
      return (await import('./update.js')).update(true)
    case 'setup':
      return setup(args === 'claude' || args === 'codex' ? args : undefined)
    case 'uninstall':
      if (!existsSync(profileDir) && !existsSync(dir)) return
      selectProfile()
      return (await import('./retire.js')).retire()
    case 'render': {
      const input = JSON.parse(readFileSync(0, 'utf8'))
      const Session = input.session_id,
        Model = input.model?.id
      let speed: Speed | undefined
      if (Session && Model) {
        speed = await control<Speed>('speed', { Session, Model }).catch(() => undefined)
      }
      const state = Model?.startsWith('omb/custom') ? await control('status').catch(() => undefined) : undefined
      console.log(render(input, speed, undefined, state) + notice())
      return
    }
    case 'prepare':
    case 'selection': {
      const row = JSON.parse(readFileSync(0, 'utf8'))
      const pre = op === 'prepare'
      if (row.hook_event_name !== (pre ? 'PreModelSwitch' : 'PostModelSwitch')) throw Error()
      try {
        await control(op, {
          Session: row.session_id,
          From: row.from_model,
          Model: row.to_model,
          Source: row.source,
          Requested: row.requested_model,
        })
      } catch {
        if (pre) {
          console.error('OpenModelBridge could not verify this change. Use the model picker.')
          process.exitCode = 2
        }
      }
      return
    }
    case 'start': {
      const row = JSON.parse(readFileSync(0, 'utf8'))
      if (row.hook_event_name !== 'SessionStart') throw Error()
      const state = await ensure()
      if (state.Frozen) return
      if (row.source === 'startup') {
        await control('start', { Session: row.session_id, Source: row.source, Model: row.model })
      } else if (row.source === 'fork') {
        console.error('OpenModelBridge blocks forks and branches. Resume the original session.')
        process.exitCode = 2
        return
      } else if (!Object.hasOwn(state.Sessions, row.session_id)) {
        return
      }
      await control('catalog')
      await syncPicker()
      return
    }
    case 'providers': {
      const state = args ? await control('status') : undefined
      const [action, Slot] = parseCommand(args, state)
      const entry = state && providerEntries(state, slots).find(p => p.slot === Slot)
      if (Slot && !entry)
        throw Error('Request refused. Provider is outside this validation.')
      if (action === 'connect') {
        console.log(
          entry!.name +
            ' · Run omb in a private terminal.\n' +
            'Choose ' +
            entry!.name +
            ' and use the hidden prompt. Return here and run /providers.\n' +
            (privatePair
              ? 'Never paste a key into Claude Code.'
              : 'Offline test only. Use synthetic keys. Never paste a key into Claude Code.'),
        )
        return
      }
      const data = await control(action === 'status' ? 'catalog' : action, { Slot, Code: entry?.code })
      if (!data.Frozen) await syncPicker()
      // Only public menu fields may cross into the mod.
      const providers = providerEntries(data, slots).map(({ slot: i, code, name }) => {
        const p = data.Providers[i]
        return {
          name,
          code,
          status: providerStatus(data, i),
          count: data.Available[i] ? (p.Models?.length ?? 0) : 0,
          stale: p.Stale,
        }
      })
      if (action === 'status') console.log(JSON.stringify(providers))
      else {
        const p = providers.find(p => p.code === entry!.code)
        if (!p) { console.log(entry!.name + ' · Disconnected'); return }
        console.log(
          p.name +
            ' · ' +
            p.status +
            (action === 'refresh' ? ' · Catalog refreshed' : '') +
            (p.count ? ' · ' + p.count + ' available in /model' : ''),
        )
      }
      return
    }
    case 'status-line': {
      const enabled = await line(args === 'on' || args === 'off' ? args === 'on' : undefined)
      console.log(
        'Status line ' +
          (enabled ? 'enabled' : 'disabled') +
          '. Use /status-line on or /status-line off.',
      )
      return
    }
    default:
      throw Error('Use npx openmodelbridge setup, omb update or npx openmodelbridge uninstall.')
  }
}
main().catch((e) => {
  // Do not surface arbitrary subprocess output, request contents or SDK errors.
  console.error(
    e instanceof Error &&
      /^(Activation blocked|Use |Unsupported platform|Unsupported Claude|Unsupported Codex|Existing |Removal pending|Memory-only|Configuration changed|Close all Claude sessions|Cannot start|Gateway unavailable|Request refused|Session |No consent|Unresolved)/.test(
        e.message,
      )
      ? e.message.split('\n')[0]
      : 'OpenModelBridge could not finish. No automatic fallback.',
  )
  process.exitCode = 1
})
