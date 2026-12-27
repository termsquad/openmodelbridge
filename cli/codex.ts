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

// Lab profile for the pinned Linux CLI. Keep tools out of the parent
// profile, control certificates and network, including loopback.
export function codexWorkspacePolicy(binary: string) {
  if (!/^\/[a-zA-Z0-9._@/-]+\/codex$/.test(binary) || binary.split('/').includes('..'))
    throw Error('Invalid Codex executable path.')
  return `
default_permissions = "omb-workspace"
[permissions.omb-workspace]
extends = ":workspace"
[permissions.omb-workspace.filesystem]
":root" = "deny"
":minimal" = "read"
":tmpdir" = "deny"
":slash_tmp" = "deny"
${JSON.stringify(binary)} = "read"
[permissions.omb-workspace.network]
enabled = false
`
}
