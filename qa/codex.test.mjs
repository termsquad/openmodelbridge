import test from 'node:test'
import assert from 'node:assert/strict'
import { codexVersion, codexModels, codexWorkspacePolicy } from '../dist/codex.js'
import { manageProvider } from '../dist/providers.js'
import { nativeCommand } from '../dist/codex-linux.js'
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

test('native Codex can launch only a trusted sibling Code Mode host', () => {
  const root = mkdtempSync(tmpdir() + '/omb-helper-')
  const binary = root + '/codex'
  const helper = binary + '-code-mode-host'
  const args = () => nativeCommand(binary, '/home/test/profile', ['app-server', '--stdio'], true)
  try {
    writeFileSync(binary, '', { mode: 0o755 })
    assert.ok(!args().includes(helper))
    writeFileSync(helper, '', { mode: 0o755 })
    const cmd = args()
    const i = cmd.indexOf(helper)
    assert.deepEqual(cmd.slice(i - 1, i + 2), ['--ro-bind', helper, helper])
    assert.ok(!cmd.includes(root))
    chmodSync(helper, 0o777)
    assert.throws(args)
    rmSync(helper)
    symlinkSync(binary, helper)
    assert.throws(args)
  } finally { rmSync(root, { recursive: true }) }
})

test('Codex identity, catalog isolation and launch guard', () => {
  assert.equal(codexVersion('codex-cli 0.180.0'), '0.180.0')
  assert.equal(codexVersion('codex-cli 0.180.1'), '0.180.1')
  for (const bad of ['codex-cli 0.180.01', '0.180.0', 'codex-cli 0.180.0\nother'])
    assert.throws(() => codexVersion(bad))
  const state = { Available: [true,true,false,true], Providers: [{},{ Models: ['a/b'] },{ Models: ['x'] },{ Models: ['a/b'] }] }
  assert.deepEqual(codexModels(state).map(x => x.model), ['omb/ci/a/b','omb/rp/a/b'])
})

test('Codex workspace policy admits the pinned executable without exposing the profile', () => {
  const file = '/home/guest/node_modules/@openai/codex-linux-x64/vendor/linux/bin/codex'
  const config = codexWorkspacePolicy(file)
  assert.ok(config.includes(JSON.stringify(file) + ' = "read"'))
  assert.ok(config.includes('":root" = "deny"'))
  assert.ok(config.includes('[permissions.omb-workspace.network]\nenabled = false'))
  for (const invalid of ['codex', '/home/../codex', '/tmp/a"/codex', '/home/user/.codex/auth.json'])
    assert.throws(() => codexWorkspacePolicy(invalid))
})

test('shared provider administration confirms destructive changes before dispatch', async () => {
  const calls = []
  const send = async (...args) => { calls.push(args) }
  for (const op of ['disable', 'disconnect']) {
    await manageProvider(op + ' fw', async prompt => {
      assert.match(prompt, /all enabled integrations/)
      return ''
    }, send)
    assert.equal(calls.length, 0)
    await manageProvider(op + ' fw', async () => 'yes', send)
    assert.deepEqual(calls.pop(), [op, { Slot: 4 }])
  }
  await assert.rejects(manageProvider('connect ci value', async () => 'yes', send))
  assert.equal(calls.length, 0)
})

import { register } from '../plugin/hooks/register.js'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

test('direct provider shortcuts cannot skip the confirmation', async () => {
  let handler
  register((name, filter, callback) => {
    if (name === 'command.run' && filter.command === 'providers') handler = callback
  })
  for (const args of ['disable ci', 'disconnect fw']) {
    let count = 0
    const reply = await handler({
      ui: { ask: async prompt => {
        count++
        assert.match(prompt, /all enabled integrations/)
        return 'Cancel'
      } },
      process: { run: () => assert.fail('dispatched after cancellation') },
    }, { args })
    assert.equal(count, 1)
    assert.equal(reply.text, 'Cancelled.')
  }
})

test('setup documents automatic discovery first and rejects ambiguous targets', () => {
  const file = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [file, ...args], { encoding: 'utf8' })
  const help = run('--help').stdout
  assert.match(help, /openmodelbridge setup\n.*Claude Code.*Codex CLI/)
  for (const name of ['claude', 'codex']) assert.ok(help.includes('openmodelbridge setup ' + name))
  for (const args of [['other'], [''], ['claude', 'codex'], ['codex', 'extra']]) {
    const result = run('setup', ...args)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /setup.*claude.*codex/)
  }
})

test('setup and toggle require an independent interactive terminal', () => {
  for (const [script, ...args] of [['cli', 'setup'], ['cli', 'setup', 'claude'], ['cli', 'setup', 'codex'], ['omb', 'codex', 'on']]) {
    const file = fileURLToPath(new URL('../dist/' + script + '.js', import.meta.url))
    const result = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /terminal|Activation blocked/)
  }
})

import { verifyCodex } from '../dist/codex-policy.js'

test('effective managed permission hooks and isolation must survive Codex configuration', () => {
  const command = '/usr/local/bin/termsquad mcp-permission-hook'
  const hook = { command, sourcePath: '/etc/codex/requirements.toml', eventName: 'permissionRequest',
    matcher: 'Bash|apply_patch', enabled: true, isManaged: true, trustStatus: 'managed', timeoutSec: 310 }
  const permissions = { extends: ':workspace', network: { enabled: false },
    filesystem: { ':root': 'deny', ':minimal': 'read', ':tmpdir': 'deny', ':slash_tmp': 'deny', '/bin/codex': 'read' } }
  const config = { permissions: { 'omb-workspace': permissions }, default_permissions: 'omb-workspace',
    features: { hooks: true, plugins: false } }
  const rule = { matcher: hook.matcher, hooks: [{ type: 'command', command, timeoutSec: 310, async: false }] }
  const requirements = { hooks: { PermissionRequest: [rule], SessionStart: [] } }
  const row = { errors: [], warnings: [], hooks: [hook] }
  const results = [{ platformOs: 'linux' }, { requirements }, { config }, { data: [row] }, { data: [] }, { data: [] }]
  const verify = () => verifyCodex(results, '/bin/codex', true)
  verify()
  permissions.network.proxy_url = null
  permissions.filesystem.glob_scan_max_depth = null
  verify()
  for (const [object, key, value] of [
    [requirements.hooks, 'SessionStart', [rule]], [rule, 'matcher', 'Other'],
    [rule, 'hooks', [...rule.hooks, ...rule.hooks]], [rule.hooks[0], 'async', true],
    [permissions, 'workspace_roots', ['/other']], [permissions, 'credentials', ['other']],
    [permissions.network, 'proxy_url', 'http://localhost'], [permissions.filesystem, '/other', 'write'],
    [hook, 'isManaged', false], [hook, 'enabled', false], [hook, 'command', '/bin/false'],
    [row, 'warnings', ['unknown requirement']], [config.features, 'hooks', false],
    [permissions.network, 'enabled', true], [permissions.filesystem, ':root', 'read'],
    [config, 'default_permissions', ':workspace'], [row, 'hooks', []], [results[5], 'data', null],
  ]) {
    const saved = object[key]
    object[key] = value
    assert.throws(verify, /Codex/)
    object[key] = saved
  }
})
