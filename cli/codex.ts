import { rows, type Snapshot } from './config.js'

// The picker and app-server protocol are version specific.
export function codexVersion(banner: string) {
  if (banner !== 'codex-cli 0.180.0') throw Error('Unsupported Codex CLI. OpenModelBridge requires 0.180.0.')
  return '0.180.0'
}

export function codexModels(snapshot: Snapshot) {
  return rows(snapshot).map(({ model, label }) => ({ model, displayName: label }))
}

// Profile for the pinned Linux CLI. Keep tools out of the parent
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
