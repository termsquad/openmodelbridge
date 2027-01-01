import test from 'node:test'
import assert from 'node:assert/strict'
import { render, rows, merge, restore, parseCommand } from '../dist/config.js'

test('picker includes every compatible entry and keeps provider identities distinct', () => {
  const snapshot = {
    Available: [true, true, true],
    Providers: [{}, { Models: ['shared', 'lab-coder', 'lab-reasoner'] }, { Models: ['shared'] }],
  }
  const opts = rows(snapshot)
  assert.deepEqual(
    opts.map((x) => x.model),
    ['omb/ci/shared', 'omb/ci/lab-coder', 'omb/ci/lab-reasoner', 'omb/cc/shared'],
  )
  assert.deepEqual(
    opts.map((x) => x.label),
    [
      'CheaperInference · shared',
      'CheaperInference · lab-coder',
      'CheaperInference · lab-reasoner',
      'Command Code · shared',
    ],
  )
  snapshot.Available[1] = false
  assert.deepEqual(
    rows(snapshot).map((x) => x.model),
    ['omb/cc/shared'],
  )
})
test('installation is repeatable and restoration preserves unrelated edits', () => {
  const old = { theme: 'light', env: { EDITOR: 'vim' }, statusLine: { command: 'original' } }
  const own = {
    env: { ANTHROPIC_BASE_URL: 'https://127.0.0.1' },
    statusLine: { command: 'custom' },
  }
  const next = merge(old, own)
  assert.deepEqual(merge(next, own), next)
  assert.deepEqual(restore({ ...next, theme: 'dark' }, old, next), { ...old, theme: 'dark' })
  assert.throws(() => restore({ ...next, statusLine: { command: 'changed' } }, old, next))
})
test('commands use a fixed vocabulary and never accept keys', () => {
  assert.deepEqual(parseCommand('refresh ci'), ['refresh', 1])
  assert.throws(() => parseCommand('connect ci value'))
  assert.throws(() => parseCommand('model ci'))
})
test('status line keeps cache reads without displaying context or guessing throughput', () => {
  const text = render({
    model: { id: 'omb/ci/shared' },
    context_window: {
      used_percentage: 40,
      current_usage: {
        input_tokens: 1,
        cache_creation_input_tokens: 1,
        cache_read_input_tokens: 8,
      },
    },
  })
  assert.match(text, /CheaperInference.*shared.*80% cache/)
  assert.doesNotMatch(text, /ctx|TPS|\$/)
})

import { target, guard } from '../dist/platform.js'
test('identify platform boundaries and reject activation outside the test guest', () => {
  for (const [os, kernel, expected] of [
    ['linux', '6.8', 'linux'],
    ['darwin', '24', 'darwin'],
    ['linux', '6.6-microsoft-standard-WSL2', 'wsl'],
    ['win32', '10', 'win32'],
  ])
    assert.equal(target(os, kernel), expected)
  assert.throws(guard)
})

import { home, settings, profile, dir } from '../dist/linux.js'
test('profile paths are outside uninstall scope and covered by tool deny rules', () => {
  const dedicated = home + '/.local/share/openmodelbridge-claude'
  assert.equal(settings, dedicated + '/settings.json')
  assert.ok(!settings.startsWith(dir + '/'))
  const rules = profile({})
  for (const root of [dedicated, home + '/.claude', home + '/.local/share/openccmodels-claude']) {
    assert.ok(rules.sandbox.filesystem.denyRead.includes(root))
    assert.ok(rules.permissions.deny.includes('Read(/' + root + '/**)'))
  }
})

test('token counts appear as a complete input/output pair including zeros', () => {
  const tokens = (total_input_tokens, total_output_tokens) =>
    render({
      model: { id: 'claude-test' },
      context_window: { total_input_tokens, total_output_tokens },
    })
  assert.match(tokens(1250, 320), /1250 tokens in \/ 320 tokens out/)
  assert.match(tokens(0, 0), /0 tokens in \/ 0 tokens out/)
  for (const counts of [
    [undefined, 3],
    [2, undefined],
    [-1, 3],
    [0, -1],
    [0.2, 1],
    ['42', 4],
  ]) {
    assert.equal(tokens(...counts), 'Anthropic · claude-test')
  }
})

import { register } from '../plugin/hooks/register.js'
function providers(answers, disabled = false) {
  let handler
  register((event, filter, fn) => {
    if (event === 'command.run' && filter.command === 'providers') handler = fn
  })
  const commands = [],
    menus = []
  const api = {
    ui: {
      ask: async (title, options) => {
        if (options.length < 2 || options.length > 4) throw Error('Invalid choice count')
        menus.push([title, ...options].join('\n'))
        const answer = answers.shift()
        if (answer === undefined) throw Error()
        return options.find((label) => label.startsWith(answer)) ?? answer
      },
    },
    process: {
      run: async (argv) => {
        const arg = argv.at(-1)
        commands.push(arg)
        return {
          exitCode: 0,
          stdout: arg
            ? 'Done'
            : JSON.stringify([
                {
                  name: 'CheaperInference',
                  code: 'ci',
                  status: disabled ? 'Disabled' : 'Connected',
                  count: 3,
                },
                { name: 'Command Code', code: 'cc', status: 'Not connected', count: 0 },
                { name: 'RouterPlus', code: 'rp', status: 'Not connected', count: 0 },
                { name: 'Fireworks Nexus', code: 'fw', status: 'Not connected', count: 0 },
              ]),
        }
      },
    },
  }
  return { commands, menus, run: (args = '') => handler(api, { args }) }
}
test('provider menu offers relevant actions and never sends typed input to the CLI', async () => {
  for (const [answers, disabled, expected] of [
    [['CheaperInference', 'Disable', 'Disable'], false, 'disable ci'],
    [['CheaperInference', 'Disable', 'Cancel'], false],
    [['CheaperInference', 'Enable'], true, 'enable ci'],
    [['CheaperInference', 'Refresh'], false, 'refresh ci'],
    [['CheaperInference', 'Update'], false, 'connect ci'],
    [['Command Code', 'Connect'], false, 'connect cc'],
    [['RouterPlus', 'Connect'], false, 'connect rp'],
    [['More providers', 'Fireworks Nexus', 'Connect'], false, 'connect fw'],
    [['CheaperInference', 'Disconnect', 'Forget'], false, 'disconnect ci'],
    [['CheaperInference', 'Disconnect'], false],
    [['CheaperInference', 'Disconnect', 'Cancel'], false],
    [['Command Code', 'Disable'], false],
    [['CheaperInference', 'fake-input'], false],
    [['fake-input'], false],
    [[], false],
  ]) {
    const menu = providers(answers, disabled)
    const result = await menu.run()
    assert.equal(result.isTextDisplayOnly, true)
    assert.match(menu.menus[0], /CheaperInference/)
    assert.deepEqual(menu.commands, expected ? ['', expected] : [''])
    assert.doesNotMatch(result.text, /fake-input/)
    if (!expected) {
      assert.match(result.text, /\/providers connect cc/)
      assert.match(result.text, /\/providers disconnect ci/)
    }
  }
  const quick = providers([])
  await quick.run('refresh ci')
  await quick.run('connect ci fake-input')
  assert.deepEqual(quick.commands, ['refresh ci'])
  assert.deepEqual(quick.menus, [])
})

test('speed bar keeps the last measurement across idle and cumulative usage changes', () => {
  const input = {
    model: { id: 'omb/ci/shared' },
    context_window: { total_input_tokens: 20, total_output_tokens: 42, used_percentage: 50 },
  }
  const status = (TPS, Tokens = 42) => render(input, { TPS, Tokens })
  assert.match(status(75, 41), /~75 TPS/)
  assert.match(render({ model: input.model }, { TPS: 75, Tokens: 41 }), /~75 TPS/)
  assert.match(status(25), /▒░░░░░░░░░ ~25 TPS/)
  assert.match(status(42.4), /▓░░░░░░░░░ ~42 TPS · 20 tokens in \/ 42 tokens out/)
  assert.match(status(50), /█░░░░░░░░░ ~50 TPS/)
  assert.match(status(75), /█▒░░░░░░░░ ~75 TPS/)
  assert.match(status(100), /██░░░░░░░░ ~100 TPS/)
  assert.match(status(475), /█████████▒ ~475 TPS/)
  assert.match(status(500), /██████████ ~500 TPS/)
  assert.match(status(1234), /██████████ ~1234 TPS/)
  for (const line of [

    status(0),
    status(-1),
    status(Infinity),
    status(NaN),
    render(input),
  ]) {
    assert.doesNotMatch(line, /ctx|TPS|█/)
    assert.match(line, /20 tokens in \/ 42 tokens out/)
  }
})

test('private validation refuses inherited identities, shared homes and active swap', async () => {
  const linux = await import('../dist/linux.js')
  const tmp = '/tmp/omb.abcdefgh/home'
  assert.equal(linux.cleanPair(tmp, tmp, {}, false), true)
  for (const name of [
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_API_KEY',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_BASE_URL',
    'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_USE_BEDROCK',
  ]) {
    assert.equal(linux.cleanPair(tmp, tmp, { [name]: 'fixture' }, false), false)
  }
  assert.equal(linux.cleanPair(tmp, tmp, {}, true), false)
  assert.equal(linux.cleanPair('/home/user', '/home/user', {}, false), false)
  assert.equal(linux.cleanPair(tmp, '/tmp/omb.ijklmnop/home', {}, false), false)
})

test('provider prompt accepts only a listed number, name or short code', async () => {
  const { providerSlot } = await import('../dist/config.js')
  for (const choice of ['1', 'CheaperInference', ' cheaperinference ', 'CI']) {
    assert.equal(providerSlot(choice, [1]), 1)
  }
  for (const choice of ['2', 'Command Code', 'command code', 'cc']) {
    assert.equal(providerSlot(choice, [1, 2]), 2)
    assert.equal(providerSlot(choice, [1]), undefined)
  }
  for (const choice of ['0', 'Anthropic', 'native', '', '1abc', '1.0', 'ci key', '3']) {
    assert.equal(providerSlot(choice, [1, 2]), undefined)
  }
})

test('all provider IDs and Nexus auto stay distinct in the picker and footer', async () => {
  const { providerSlot } = await import('../dist/config.js')
  const ids = ['shared', 'shared', 'shared', 'auto']
  const choices = rows({
    Providers: [{}, ...ids.map((id) => ({ Models: [id] }))],
    Available: [true, true, true, true, true],
  })
  assert.deepEqual(choices.map((x) => x.model), [
    'omb/ci/shared', 'omb/cc/shared', 'omb/rp/shared', 'omb/fw/auto',
  ])
  for (const [i, code] of ['ci', 'cc', 'rp', 'fw'].entries()) {
    assert.deepEqual(parseCommand('refresh ' + code), ['refresh', i + 1])
    assert.equal(render({ model: { id: choices[i].model } }), choices[i].label)
    assert.throws(() => parseCommand('connect ' + code + ' secret'))
  }
  assert.equal(providerSlot('routerplus', [1, 2, 3, 4]), 3)
  for (const name of ['4', 'fw', 'Nexus', 'Fireworks', 'Fireworks Nexus'])
    assert.equal(providerSlot(name, [1, 2, 3, 4]), 4)
})

test('cache metrics require consistent nonnegative token counts', () => {
  for (const bad of [-1, 0.1, '1', null, Number.NaN]) {
    const current_usage = { input_tokens: bad, cache_creation_input_tokens: 0, cache_read_input_tokens: 8 }
    assert.doesNotMatch(render({ context_window: { current_usage } }), /% cache/)
  }
})

test('provider codes, account rows and custom identities stay distinct', async () => {
 const { codes, providerEntries } = await import('../dist/config.js')
 const { codexModels } = await import('../dist/codex.js')
 const { destination, sameExternalProvider } = await import('../dist/codex-picker.js')
 const Providers = codes.map(()=>({ Models: [] }))
 const Available = codes.map(()=>false)
 assert.equal(codes.length,18)
 Providers[6]={ Models:['vendor/model'], Details:{'vendor/model':{Efforts:['low','high'],Default:'high',Context:256000}} }
 Available[6]=true
 for (const Code of ['custom1','custom2']) {
   Providers.push({Code,Name:'Local',Models:['vendor/model']})
   Available.push(true)
 }
 const state={Providers,Available}
 const models=codexModels(state)
 assert.deepEqual(models.map(r=>r.model),['omb/oc/vendor/model','omb/custom1/vendor/model','omb/custom2/vendor/model'])
 assert.deepEqual(models[0].efforts,['low','high'])
 assert.equal(models[0].context,256000)
 assert.equal(sameExternalProvider(models[1].model,models[2].model),false)
 assert.match(destination(models[1].model,new Set(),state),/Local.*vendor\/model/)
 assert.match(render({model:{id:models[2].model}},undefined,undefined,state),/Local.*vendor\/model/)
 assert.deepEqual(parseCommand('disable custom2',state),['disable',19])
 assert.throws(()=>parseCommand('refresh custom3',state))
 assert.throws(()=>parseCommand('disconnect custom1 key',state))
 assert.equal(new Set(providerEntries(state).map(x=>x.name)).size,19)
})
