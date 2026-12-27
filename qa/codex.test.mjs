import test from 'node:test'
import assert from 'node:assert/strict'
import { codexVersion, codexModels, codexBlocked, codexWorkspacePolicy } from '../dist/codex.js'
import { manageProvider } from '../dist/providers.js'

test('Codex pin, catalog isolation and launch guard', () => {
  assert.equal(codexVersion('codex-cli 0.180.0'), '0.180.0')
  for (const bad of ['codex-cli 0.180.1', '0.180.0', 'codex-cli 0.180.0\nother'])
    assert.throws(() => codexVersion(bad))
  const state = { Available: [true,true,false,true], Providers: [{},{ Models: ['a/b'] },{ Models: ['x'] },{ Models: ['a/b'] }] }
  assert.deepEqual(codexModels(state).map(x => x.model), ['omb/ci/a/b','omb/rp/a/b'])
  assert.match(codexBlocked, /blocked/)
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

test('account entry points refuse Codex without starting an installer', () => {
  for (const [script, ...args] of [['cli', 'setup', 'codex'], ['omb', 'codex', 'on']]) {
    const file = fileURLToPath(new URL('../dist/' + script + '.js', import.meta.url))
    const result = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Codex integration blocked/)
  }
})
