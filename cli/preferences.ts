import { existsSync, rmSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { rows, type Settings } from './config.js'
import { cli, control, dir, json, node, settings, write } from './runtime.js'
import { lockFile } from './platform.js'

const meta = dir + '/install.json'
const journal = dir + '/preference.json'
export const removing = dir + '/removing.json'

type Change = { key: 'modelPicker' | 'statusLine', value?: Settings, line?: boolean, consent?: boolean }

// Replay one owned field only. Keep unrelated edits and stop on conflicts.
function apply(change: Change, pending: boolean) {
  const { key, value } = change
  if (key !== 'modelPicker' && key !== 'statusLine') throw Error()
  const m = json(meta)
  const current = json(settings)
  const applied = same(current[key], value)
  if (!same(current[key], m.installed[key]) && !(pending && applied))
    throw Error('Configuration changed. Resolve the conflicting preference before continuing.')
  if (key === 'statusLine') {
    if (change.line && !m.statusConsent && !change.consent) throw Error()
    m.statusConsent ||= change.consent
    m.line = change.line
  } else if (applied && !pending) return
  if (!pending) write(journal, change)
  if (!applied) write(settings, { ...current, [key]: value })
  m.installed[key] = value
  write(meta, m)
  rmSync(journal)
}

export async function preferences<T>(work: () => T | Promise<T>): Promise<T> {
  const release = lockFile('preferences')
  try {
    if (existsSync(removing)) throw Error('Removal pending. Run uninstall to finish.')
    if (existsSync(dir + '/adding.json')) throw Error('Configuration changed. Run setup again.')
    if (existsSync(journal)) apply(json(journal), true)
    return await work()
  } finally {
    release()
  }
}

export function syncPicker() {
  return preferences(async () => {
    // Read the latest gateway snapshot inside the lock. A slower response
    // from another session must never reintroduce a disconnected provider.
    const data = await control('status')
    if (data.Frozen) return
    const installed = json(meta)
    if (!installed.original) return
    const previous = installed.before.modelPicker ?? {}
    const options = [...(previous.options ?? []), ...rows(data)]
    apply({ key: 'modelPicker', value: { ...previous, options } }, false)
  })
}

export const statusCommand = { type: 'command', command: node + ' ' + cli + ' render' }

export function line(enabled?: boolean, consent = false) {
  return preferences(() => {
    if (enabled !== undefined) {
      const value = enabled ? statusCommand
        : json(meta).before.statusLine
      apply({ key: 'statusLine', value, line: enabled, consent }, false)
    }
    return Boolean(json(meta).line)
  })
}
