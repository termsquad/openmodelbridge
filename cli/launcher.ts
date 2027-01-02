import { lstatSync } from 'node:fs'
import { dir, profile } from './platform.js'
import { json, write } from './runtime.js'

// Keep this independent of picker refreshes, profile settings and runtime upgrades.
type Client = 'claude' | 'codex' | 'codex-status-line'

export function integrationMode(client: Client): 'on' | 'off' {
  const modeFile = dir + '/' + client + '-mode.json'
  const stat = lstatSync(modeFile, { throwIfNoEntry: false })
  if (!stat) return 'on'
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!() || stat.mode & 0o077) throw Error()
  const mode = json(modeFile)
  if (mode !== 'on' && mode !== 'off') throw Error()
  return mode
}

export function claudeMode() {
  return integrationMode('claude')
}

export function setIntegrationMode(client: Client, mode: 'on' | 'off') {
  if (integrationMode(client) !== mode) write(dir + '/' + client + '-mode.json', mode)
}

// Only merge settings the caller already put on the command line. Inlining
// file contents could expose secrets in the process list.
export function launchArgs(args: string[], models: string[] | null, env: NodeJS.ProcessEnv) {
  const rest = [...args]
  let input: any = {}
  let found = false
  for (let i = 0; i < rest.length && rest[i] !== '--'; i++) {
    const flag = rest[i]
    if (models === null && /^--(?:fallback-)?model(?:=|$)/.test(flag)) {
      const id = flag.includes('=') ? flag.slice(flag.indexOf('=') + 1) : rest[i + 1]
      if (id?.startsWith('omb/')) throw Error()
    }
    if (flag === '--setting-sources' || flag.startsWith('--setting-sources=')) {
      const sources = flag.includes('=') ? flag.split('=')[1] : rest[++i]
      if (!sources?.split(',').includes('user')) throw Error()
    }
    if (flag !== '--settings' && !flag.startsWith('--settings=')) continue
    if (found) throw Error()
    found = true
    const raw = flag === '--settings' ? rest[i + 1] : flag.slice('--settings='.length)
    if (!raw?.trimStart().startsWith('{')) throw Error()
    input = JSON.parse(raw)
    rest.splice(i--, flag === '--settings' ? 2 : 1)
  }
  // Claude Code applies additional restrictions to project sandbox entries
  // when allowUnsandboxedCommands is false in the command-line scope.
  if ('sandbox' in input) throw Error()
  const permissions = input.permissions ?? {}
  if (typeof permissions !== 'object' || Array.isArray(permissions) ||
      ('deny' in permissions && !Array.isArray(permissions.deny))) throw Error()
  const policy = profile({ permissions })
  // The original profile still needs tool isolation while the gateway holds keys.
  if (models === null) {
    if (input.model?.startsWith('omb/') || input.env?.CLAUDE_CONFIG_DIR ||
        Object.values(input.modelOverrides ?? {}).some(id => String(id).startsWith('omb/'))) throw Error()
    const settings = { ...input, sandbox: policy.sandbox, permissions: policy.permissions }
    return ['--settings', JSON.stringify(settings), ...rest]
  }
  const route: Record<string, string> = { ...policy.env }
  // A retry without prior reasoning would silently change the conversation.
  route.CLAUDE_CODE_DISABLE_REPLAYED_THINKING_PROBE = '1'
  for (const id of [
    'BEDROCK',
    'MANTLE',
    'VERTEX',
    'FOUNDRY',
    'ANTHROPIC_AWS',
    'ANTHROPIC_GOOGLE_CLOUD',
  ])
    route['CLAUDE_CODE_USE_' + id] = '0'
  const vars = input.env === undefined ? {} : input.env
  const overrides = input.modelOverrides === undefined ? {} : input.modelOverrides
  for (const field of [vars, overrides]) {
    if (
      !field ||
      typeof field !== 'object' ||
      Array.isArray(field) ||
      Object.values(field).some((v) => typeof v !== 'string')
    )
      throw Error()
  }
  if ('CLAUDE_CONFIG_DIR' in vars || Object.keys(vars).some(k => k.startsWith('CLAUDE_CODE_CLIENT_'))) throw Error()
  for (const [k, v] of Object.entries(route)) if (k in vars && vars[k] !== v) throw Error()
  const bypass = [
    vars.NO_PROXY,
    vars.no_proxy,
    env.NO_PROXY,
    env.no_proxy,
    'localhost',
    '127.0.0.1',
  ]
    .filter(Boolean)
    .join(',')
  for (const id of [
    'claude-sonnet-4-6',
    'claude-sonnet-5-6',
    'claude-opus-4-6',
    'claude-haiku-4-5-20251001',
    ...models,
  ]) {
    if (id in overrides && overrides[id] !== id) throw Error()
    overrides[id] = id
  }
  const settings = {
    ...input,
    sandbox: policy.sandbox,
    permissions: policy.permissions,
    env: { ...vars, ...route, NO_PROXY: bypass, no_proxy: bypass },
    modelOverrides: overrides,
  }
  return ['--settings', JSON.stringify(settings), ...rest]
}
