import { isDeepStrictEqual as same } from 'node:util'

export type Settings = Record<string, any>
export type Snapshot = {
  Unlocked?: boolean; Storage?: string; ProtectionBlocked?: boolean
  Providers: {
    Models: string[] | null; Stale: boolean; Disabled: boolean; Keyring: boolean; Sealed?: boolean
    Code?: string; Name?: string; Base?: string; Variant?: string; NoKey?: boolean
    Confirm?: boolean; Manual?: boolean; Catalog?: string[]; Selected?: string[]
    Details?: Record<string, { Context?: number; Output?: number; Efforts?: string[]; Default?: string }>
  }[]
  Sessions: Record<
    string,
    { Model: string; NativeOnly?: boolean; NativeTurn: boolean; Verified: boolean }
  >
  Frozen: boolean
  Available: boolean[]
  PID: number
  Connected?: string
}
export const names = ['Anthropic', 'CheaperInference', 'Command Code', 'RouterPlus', 'Fireworks Nexus',
  'OpenDesign', 'OpenCode Go', 'OMP Pass', 'Z.AI GLM Coding Plan', 'Kimi Code', 'MiniMax Token Plan',
  'Xiaomi MiMo Token Plan', 'Alibaba Cloud Coding Plan', 'StepFun', 'OpenRouter', 'DeepSeek API',
  'Charm Hyper', 'Wafer Serverless']
export const codes = ['native', 'ci', 'cc', 'rp', 'fw', 'od', 'oc', 'omp', 'zai', 'kimi', 'mm', 'mimo', 'ali', 'step', 'or', 'ds', 'hyper', 'wafer']
export const externalSlots = codes.map((_, i) => i).slice(1)

const international = { '': 'International', china: 'China' }
export const regions: Record<string, Record<string, string>> = {
  zai: international, kimi: international, mm: international, ali: international,
  mimo: { singapore: 'Singapore', china: 'China', europe: 'Europe' },
  step: { '': 'International Step Plan', api: 'International API', china: 'China Step Plan', 'china-api': 'China API' },
}

export function providerEntries(data: Snapshot, slots = externalSlots) {
  return data.Providers.flatMap((p, slot) => {
    if (!slots.includes(slot) && !(slot >= codes.length && slots.includes(5) && p.Code)) return []
    const code = p.Code ?? codes[slot]
    const name = p.Name ? p.Name + ' (' + code + ')' : names[slot]
    return [{ slot, code, name }]
  })
}

export function externalModel(id: string) {
  const match = /^omb\/([a-z]+(?:-[1-9][0-9]*)?|custom[1-9][0-9]*)\/([a-zA-Z0-9][a-zA-Z0-9._:/-]{0,180})$/.exec(id)
  if (!match) return
  const code = match[1]
  const slot = codes.indexOf(code.split('-')[0])
  if (slot <= 0 && !code.startsWith('custom') || slot < 5 && code.includes('-')) return
  return { code, slot, id: match[2] }
}

export function providerName(code: string, data?: Snapshot) {
  const entry = data && providerEntries(data).find(x => x.code === code)
  return entry?.name ?? names[codes.indexOf(code.split('-')[0])] ?? 'Custom Provider (' + code + ')'
}

export function readyLabel(slot: number) {
  return codes[slot] === 'cc' ? 'Key configured' : 'Connected'
}

export function providerStatus(data: Snapshot, slot: number, ready = readyLabel(slot)) {
  const p = data.Providers[slot]
  if (p.Disabled) return 'Disabled'
  if (data.Available[slot]) return ready
  if (p.Sealed && !data.Unlocked) return 'Locked · run omb unlock'
  if (p.Keyring && !p.Sealed) return 'Migration pending'
  return p.Keyring ? 'Keyring unavailable' : 'Not connected'
}

export function providerSlot(input: string, slots: number[], data?: Snapshot) {
  const value = input.trim().toLowerCase()
  if (value === 'fireworks' || value === 'nexus') return slots.find((i) => codes[i] === 'fw')
  const entries = data ? providerEntries(data, slots) : slots.map(slot => ({ slot, name: names[slot], code: codes[slot] }))
  const matches = entries.filter(({ slot, name, code }) =>
    value === String(slot < codes.length ? slot : slot + 1) || value === name.toLowerCase() ||
    value === code || value === codes[slot] || value === data?.Providers[slot].Name?.toLowerCase())
  return matches.length === 1 ? matches[0].slot : undefined
}

export function rows(data: Snapshot) {
  return providerEntries(data).flatMap(({ slot: i, code, name }) =>
    data.Available[i]
      ? (data.Providers[i].Models ?? []).map((id) => ({
          model: 'omb/' + code + '/' + id,
          label: name + ' · ' + id,
        }))
      : [],
  )
}

export function merge(base: Settings, own: Settings) {
  const result = { ...base, ...own }
  if (own.env) result.env = { ...base.env, ...own.env }
  return result
}

// Revert only keys that the installer actually changed.
export function restore(current: Settings, before: Settings, installed: Settings): Settings {
  const result = { ...current }
  for (const k of Object.keys(installed)) {
    if (same(before[k], installed[k])) continue
    if (k === 'env') {
      result.env = restore(current.env ?? {}, before.env ?? {}, installed.env)
      if (!before.env && !Object.keys(result.env).length) delete result.env
      continue
    }
    if (!same(current[k], installed[k])) throw Error('Configuration changed. Removal paused.')
    if (k in before) result[k] = before[k]
    else delete result[k]
  }
  return result
}

export function parseCommand(args: string, data?: Snapshot): [string, number] {
  if (!args) return ['status', 0]
  const match = /^(refresh|connect|disconnect|disable|enable) ([a-z]+(?:-[1-9][0-9]*)?|custom[1-9][0-9]*)$/.exec(args)
  if (!match) throw Error('Use /providers for help.')
  const slot = data ? providerEntries(data).find(x => x.code === match[2])?.slot : codes.indexOf(match[2])
  if (!slot || slot < 0) throw Error('Use /providers for help.')
  return [match[1], slot]
}

export type Speed = { Tokens: number; TPS: number }
export function render(input: Settings, speed?: Speed, native?: 'OpenAI', data?: Snapshot) {
  const id = String(input.model?.id ?? 'unknown').replace(/[^a-zA-Z0-9._:/-]/g, '')
  const external = externalModel(id)
  const provider = external
    ? providerName(external.code, data)
    : native ?? (id.startsWith('claude-')
      ? 'Anthropic'
      : 'Unknown')
  const parts = [provider, external?.id ?? id]
  const ctx = input.context_window ?? {}
  if (
    speed &&
    speed.Tokens > 0 &&
    Number.isFinite(speed.TPS) &&
    speed.TPS > 0
  ) {
    // Use the terminal foreground at different densities so light themes work too.
    const cells = Math.min(10, speed.TPS / 50)
    const full = Math.floor(cells)
    const fraction = cells - full
    const shade = fraction >= 0.75 ? '▓' : fraction >= 0.25 ? '▒' : ''
    const bar = ('█'.repeat(full) + shade).padEnd(10, '░')
    const rate =
      speed.TPS < 0.1
        ? '<0.1'
        : '~' + (speed.TPS < 10 ? speed.TPS.toFixed(1) : Math.round(speed.TPS))
    parts.push(bar + ' ' + rate + ' TPS')
  }
  const u = ctx.current_usage
  if (u) {
    const counts = [u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens]
    const total = counts.every(n => Number.isSafeInteger(n) && n >= 0)
      ? counts.reduce((sum, n) => sum + n, 0) : 0
    if (Number.isSafeInteger(total) && total > 0)
      parts.push(Math.round((100 * u.cache_read_input_tokens) / total) + '% cache')
  }
  const { total_input_tokens: received, total_output_tokens: generated } = ctx
  if ([received, generated].every((n) => Number.isSafeInteger(n) && n >= 0))
    parts.push(received + ' tokens in / ' + generated + ' tokens out')
  return parts.join(' · ')
}
