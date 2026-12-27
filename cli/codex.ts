import { rows, type Snapshot } from './config.js'

// This is the tested lab protocol, not an account-build compatibility claim.
export function codexVersion(banner: string) {
  if (banner !== 'codex-cli 0.180.0') throw Error('Unsupported Codex CLI.')
  return '0.180.0'
}

export function codexModels(snapshot: Snapshot) {
  return rows(snapshot).map(({ model, label }) => ({ model, displayName: label }))
}

export const codexBlocked =
  'Codex integration blocked. Codex cannot resume an OpenAI thread with a different provider.'
