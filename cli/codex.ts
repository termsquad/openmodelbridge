import { rows, providerEntries, type Snapshot } from './config.js'

// The picker and app-server protocol are version specific.
export function codexVersion(banner: string) {
  if (banner !== 'codex-cli 0.180.0') throw Error('Unsupported Codex CLI. OpenModelBridge requires 0.180.0.')
  return '0.180.0'
}

export function codexModels(snapshot: Snapshot) {
  const entries = new Map(providerEntries(snapshot).map(p => [p.code, p.slot]))
  return rows(snapshot).map(({ model, label }) => {
    const [, code, ...id] = model.split('/')
    const slot = entries.get(code)!
    const details = snapshot.Providers[slot].Details?.[id.join('/')]
    return { model, displayName: label, context: details?.Context,
      efforts: details?.Efforts, defaultEffort: details?.Default, legacy: slot < 5 }
  })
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
