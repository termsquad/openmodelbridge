import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexPicker } from '../dist/codex-picker.js'

const gpt = 'gpt-5.4'
const nativeCatalog = (...models) => ({
  data: models.map((model, i) => ({ id: model, model, hidden: false, isDefault: i === 0 })),
  nextCursor: null,
})
const next = 'omb/ci/vendor/shared'
const threadId = 'single'
const choice = model => ({ threadId, model, collaborationMode: { settings: { model } } })
const update = { id: 3, method: 'thread/settings/update', params: choice(next) }
const effective = {
  method: 'thread/settings/updated',
  params: { threadId, threadSettings: { modelProvider: 'omb', model: next } },
}
const save = {
  id: 5, method: 'config/batchWrite', params: { edits: [
    { keyPath: 'model', value: next }, { keyPath: 'model_reasoning_effort', value: 'medium' },
  ] },
}
const ok = id => ({ id, result: {} })
const saved = { id: 5, result: { status: 'ok' } }
const turn = model => ({ id: 6, method: 'turn/start', params: choice(model) })

async function fixture() {
  const calls = []
  let time = 0
  const picker = new CodexPicker(async (op, fields) => { calls.push([op, fields]) }, () => time)
  const client = message => picker.receive('client', message)
  const server = message => picker.receive('server', message)
  await client({ id: 1, method: 'thread/start', params: { ephemeral: false } })
  await server({ id: 1, result: { thread: { id: threadId, ephemeral: false }, modelProvider: 'omb', model: gpt } })
  assert.deepEqual(calls.shift(), ['codex-start', { Source: 'startup', Model: gpt, Session: threadId }])
  await client({ id: 2, method: 'model/list', params: {} })
  await server({ id: 2, result: { data: [{ model: gpt }, { model: next }] } })
  return { calls, client, server, picker, expire() { time += 30001 } }
}

test('switching models at one external provider completes in the picker without a transfer form', async () => {
  const first = 'omb/ci/vendor/first'
  const calls = []
  const picker = new CodexPicker(async op => calls.push(op), undefined, first)
  await picker.receive('client', { id: 1, method: 'thread/start', params: { ephemeral: false } })
  await picker.receive('server', { id: 1, result: { thread: { id: threadId, ephemeral: false }, modelProvider: 'omb', model: first } })
  await picker.receive('client', { id: 2, method: 'model/list' })
  await picker.receive('server', { id: 2, result: { data: [{ model: first }, { model: next }] } })
  await picker.receive('client', update)
  await picker.receive('server', ok(3))
  await picker.receive('server', effective)
  await picker.receive('client', save)
  assert.equal(await picker.receive('server', saved), undefined)
  assert.deepEqual(calls, ['codex-start', 'codex-prepare', 'codex-selection'])
  await picker.receive('client', turn(next))
  assert.equal(picker.externalThread, threadId)
})

test('external-only picker refuses transfer after an interrupted turn', async () => {
  const first = 'omb/cc/first'
  const calls = []
  const picker = new CodexPicker(async op => calls.push(op), undefined, first)
  await picker.receive('client', { id: 1, method: 'thread/start', params: { ephemeral: false } })
  await picker.receive('server', { id: 1, result: { thread: { id: threadId, ephemeral: false }, modelProvider: 'omb', model: first } })
  for (const status of ['interrupted', 'completed']) {
    await picker.receive('client', turn(first))
    await picker.receive('server', { method: 'turn/started', params: { threadId, turn: { id: status } } })
    await picker.receive('server', { method: 'turn/completed', params: { threadId, turn: { id: status, status } } })
  }
  await picker.receive('client', { id: 2, method: 'model/list' })
  await picker.receive('server', { id: 2, result: { data: [{ model: next }] } })
  assert.match((await picker.receive('client', update)).error.message, /incomplete turn/)
  assert.deepEqual(calls, ['codex-start'])
})

test('only an active external turn exposes its exact thread to the private transport', async () => {
  const { picker, client, server } = await fixture()
  await client(turn(gpt))
  assert.equal(picker.externalThread, undefined)
  await server({ method: 'turn/started', params: { threadId, turn: { id: 'one' } } })
  await server({ method: 'turn/completed', params: { threadId, turn: { id: 'one', status: 'completed' } } })
  await client({ id: 8, method: 'model/list' })
  await server({ id: 8, result: { data: [{ model: next }] } })
  await client(update)
  await server(ok(3))
  await server(effective)
  await client(save)
  const form = await server(saved)
  await client({ id: form.id, result: { action: 'accept', content: { share: 'Share context' } } })
  assert.equal(picker.externalThread, undefined)
  await client(turn(next))
  assert.equal(picker.externalThread, threadId)
  await server({ method: 'turn/started', params: { threadId, turn: { id: 'two' } } })
  assert.equal(picker.externalThread, threadId)
  await server({ method: 'turn/completed', params: { threadId, turn: { id: 'two' } } })
  assert.equal(picker.externalThread, undefined)
  await client(turn(next))
  await assert.rejects(client(turn(next)))
  assert.equal(picker.externalThread, undefined)
})

test('only a correlated effective change and successful save complete selection', async () => {
  for (const notificationFirst of [true, false]) {
    const { client, server, calls } = await fixture()
    await client(update)
    if (notificationFirst) await server(effective)
    await server(ok(3))
    await client({ id: 4, method: update.method, params: { ...choice(next), model: null } })
    if (!notificationFirst) await server(effective)
    await server(ok(4))
    await client(save)
    assert.deepEqual(calls.map(c => c[0]), ['codex-prepare'])
    const prompt = await server(saved)
    assert.equal(prompt.method, 'mcpServer/elicitation/request')
    assert.equal(prompt.params.threadId, threadId)
    assert.match(prompt.params.message, /CheaperInference/)
    assert.match(prompt.params.message, /tool results/)
    assert.deepEqual(calls.map(c => c[0]), ['codex-prepare'])
    assert.equal(await client({ id: prompt.id, result: { action: 'accept', content: { share: 'Share context' } } }), false)
    await client(turn(next))
    const fields = { Session: threadId, From: gpt, Requested: next, Model: next, Source: 'terminal' }
    assert.deepEqual(calls, [['codex-prepare', fields], ['codex-selection', fields]])
  }
})

async function prompted() {
  const f = await fixture()
  await f.client(update)
  await f.server(ok(3))
  await f.server(effective)
  await f.client(save)
  f.prompt = await f.server(saved)
  return f
}

test('declining, escaping or leaving the default denies transfer, then allows returning', async () => {
  for (const result of [{ action: 'cancel' }, { action: 'decline' },
    { action: 'accept', content: { share: 'Do not share' } }, { action: 'accept', content: null }]) {
    const f = await prompted()
    assert.equal(await f.client({ id: f.prompt.id, result }), false)
    assert.deepEqual(f.calls.map(c => c[0]), ['codex-prepare', 'codex-cancel'])
    const reply = await f.client(turn(next))
    assert.equal(reply.id, 6)
    assert.match(reply.error.message, /\/model/)
    await f.client({ ...update, id: 8, params: choice(gpt) })
    await f.server({ ...effective, params: { threadId, threadSettings: { modelProvider: 'omb', model: gpt } } })
    await f.client(turn(gpt))
    assert.equal(f.calls.length, 2)
  }
})

test('wrong, replayed and early consent cannot authorize an inference', async () => {
  for (const kind of ['wrong', 'replay', 'early', 'collision']) {
    const f = await prompted()
    const reply = { id: f.prompt.id, result: { action: 'accept', content: { share: 'Share context' } } }
    if (kind === 'wrong') reply.id += 'wrong'
    if (kind === 'replay') await f.client({ id: f.prompt.id, result: { action: 'cancel' } })
    await assert.rejects(kind === 'early' ? f.client(turn(next)) :
      kind === 'collision' ? f.server(f.prompt) : f.client(reply))
    assert.ok(!f.calls.some(c => c[0] === 'codex-selection'))
  }
})

test('a late approval expires without tearing down the conversation', async () => {
  const f = await prompted()
  f.expire()
  assert.equal(await f.client({ id: f.prompt.id, result: { action: 'accept', content: { share: 'Share context' } } }), false)
  assert.deepEqual(f.calls.map(c => c[0]), ['codex-prepare', 'codex-cancel'])
  const reply = await f.client(turn(next))
  assert.equal(reply.error.code, -32600)
  await f.client({ id: 8, method: 'model/list' })
})

test('cancel, settings-only writes and title threads cannot grant a switch', async () => {
  const { client, server, calls } = await fixture()
  await client(save)
  await server(saved)
  await client({ id: 7, method: 'thread/start', params: { ephemeral: true } })
  await server({ id: 7, result: { thread: { id: 'temporary', ephemeral: true }, model: next } })
  await client(turn(gpt))
  assert.deepEqual(calls, [])
  await assert.rejects(client(turn(next)))
})

test('a failed or ambiguous transaction never authorizes or recovers by replay', async () => {
  for (const fault of [
    async f => f.server({ id: 3, error: { code: -32600 } }),
    async f => f.client(update),
    async f => f.client({ ...update, id: 7, params: choice(gpt) }),
    async f => f.server({ ...effective, params: { ...effective.params, threadId: 'other' } }),
    async f => f.server({ ...effective, params: { threadId, threadSettings: { model: next, modelProvider: 'other' } } }),
    async f => f.client(turn(next)),
    async f => f.client({ method: 'thread/resume', id: 8, params: { threadId } }),
    async f => { f.expire(); await f.server(ok(3)) },
    async f => { await f.server(ok(3)); await f.server(effective); await f.client(save); await f.server({ id: 5, error: {} }) },
  ]) {
    const f = await fixture()
    await f.client(update)
    await assert.rejects(fault(f))
    await assert.rejects(f.server(saved))
    assert.deepEqual(f.calls.map(c => c[0]), ['codex-prepare'])
  }
})

test('a stale model list or an active turn cannot start a proposal', async () => {
  for (const active of [true, false]) {
    const f = await fixture()
    if (active) {
      await f.client(turn(gpt))
      await f.server({ method: 'turn/started', params: { threadId, turn: { id: 'busy' } } })
      await f.client({ id: 8, method: 'model/list' })
      await f.server({ id: 8, result: { data: [{ model: next }] } })
    } else {
      f.expire()
    }
    await assert.rejects(f.client(update))
    assert.deepEqual(f.calls, [])
  }
})

test('reject replayed settings receipts and reused RPC ids', async () => {
  for (const replay of [
    f => f.server(ok(3)),
    f => f.client({ ...save, id: 3 }),
    f => f.client({ ...update, params: { ...choice(next), model: null } }),
  ]) {
    const f = await fixture()
    await f.client(update)
    await f.server(ok(3))
    await f.server(effective)
    await assert.rejects(replay(f))
    assert.deepEqual(f.calls.map(c => c[0]), ['codex-prepare'])
  }
})

test('mismatched and overridden saves cannot complete a transaction', async () => {
  for (const mismatch of [true, false]) {
    const f = await fixture()
    await f.client(update)
    await f.server(ok(3))
    await f.server(effective)
    if (mismatch) {
      const wrong = structuredClone(save)
      wrong.params.edits[0].value = gpt
      await assert.rejects(f.client(wrong))
    } else {
      await f.client(save)
      await assert.rejects(f.server({ id: 5, result: { status: 'okOverridden' } }))
    }
    assert.deepEqual(f.calls.map(c => c[0]), ['codex-prepare'])
  }
})

test('a settings acknowledgment and save without an effective change are insufficient', async () => {
  const f = await fixture()
  await f.client(update)
  await f.server(ok(3))
  await f.client(save)
  await f.server(saved)
  await assert.rejects(f.client(turn(next)))
  assert.deepEqual(f.calls.map(c => c[0]), ['codex-prepare'])
})

test('catalog exclusions and foreign startup responses cannot grant access', async () => {
  const f = await fixture()
  await f.client({ id: 8, method: 'model/list' })
  await f.server({ id: 8, result: { data: [{ model: next, hidden: true }] } })
  await assert.rejects(f.client(update))
  assert.deepEqual(f.calls, [])
  const picker = new CodexPicker(async () => { f.calls.push('unexpected') })
  await picker.receive('client', { id: 1, method: 'thread/start', params: { ephemeral: false } })
  await assert.rejects(picker.receive('server', { id: 1, result: {
    thread: { id: threadId, ephemeral: false }, modelProvider: 'openai', model: gpt,
  } }))
  assert.deepEqual(f.calls, [])
})

test('a provider-only profile pins its first model and never admits GPT', async () => {
  for (const model of [gpt, next]) {
    const calls = []
    const picker = new CodexPicker(async op => { calls.push(op) }, () => 0, next)
    await picker.receive('client', { id: 1, method: 'thread/start', params: { ephemeral: false } })
    const start = picker.receive('server', { id: 1, result: {
      thread: { id: threadId, ephemeral: false }, modelProvider: 'omb', model,
    } })
    if (model === gpt) {
      await assert.rejects(start)
      assert.deepEqual(calls, [])
      continue
    }
    await start
    await picker.receive('client', { id: 2, method: 'model/list' })
    await picker.receive('server', { id: 2, result: { data: [{ model: gpt }] } })
    await assert.rejects(picker.receive('client', { ...update, params: choice(gpt) }))
    assert.deepEqual(calls, ['codex-start'])
  }
})

test('a provider boundary requires consent and hands off once without routing OpenAI through OMB', async () => {
  const calls = []
  const picker = new CodexPicker(async op => calls.push(op), undefined, gpt, {
    nativeProvider: 'openai', nativeCatalog: nativeCatalog(gpt),
    handoff: async (id, model) => calls.push([id, model]),
  })
  const client = message => picker.receive('client', message)
  const server = message => picker.receive('server', message)
  await client({ id: 1, method: 'thread/start', params: { ephemeral: false } })
  await server({ id: 1, result: { thread: { id: threadId, ephemeral: false, modelProvider: 'openai' },
    model: gpt, modelProvider: 'openai' } })
  await client({ id: 2, method: 'model/list' })
  await server({ id: 2, result: { data: [{ model: next }] } })
  await client(update)
  await server(ok(3))
  await server({ ...effective, params: { threadId, threadSettings: { modelProvider: 'openai', model: next } } })
  await client(save)
  const form = await server(saved)
  assert.match(form.params.message, /new thread/)
  assert.deepEqual(calls, [])
  await client({ id: form.id, result: { action: 'accept', content: { share: 'Share context' } } })
  assert.deepEqual(calls, [[threadId, next]])
  await assert.rejects(client(turn(next)))
})

test('a repeated handoff rejects cyclic or incomplete ancestry before launching', () => {
  for (const ancestors of [[threadId], ['parent'], ['root', 'root'], [''], [null]]) {
    assert.throws(() => new CodexPicker(async () => assert.fail(), undefined, next, {
      nativeProvider: 'openai', nativeCatalog: nativeCatalog(gpt),
      resume: { id: threadId, parent: 'parent', ancestors }, handoff: async () => assert.fail(),
    }))
  }
})

test('only the exact approved child of the previous thread can resume', async () => {
  for (const [id, forkedFromId, modelProvider] of [['wrong', 'parent', 'omb'], [threadId, 'wrong', 'omb'],
    [threadId, 'parent', 'openai'], [threadId, 'parent', 'omb']]) {
    const calls = []
    const picker = new CodexPicker(async op => calls.push(op), undefined, next, {
      nativeProvider: 'openai', nativeCatalog: nativeCatalog(gpt),
      resume: { id: threadId, parent: 'parent' }, handoff: async () => assert.fail(),
    })
    await picker.receive('client', { id: 1, method: 'thread/resume', params: { threadId } })
    const reply = picker.receive('server', { id: 1, result: {
      model: next, modelProvider, thread: { id, forkedFromId, ephemeral: false, modelProvider },
    } })
    if (id === threadId && forkedFromId === 'parent' && modelProvider === 'omb') {
      await reply
      assert.deepEqual(calls, ['codex-start'])
    } else {
      await assert.rejects(reply)
      assert.deepEqual(calls, [])
    }
  }
})

test('fork recovery rejects alternate sources before resuming the child', async () => {
  for (const extra of [{ threadId: 'other' }, { path: '/other' }, { history: [] }, { modelProvider: 'openai' }]) {
    const picker = new CodexPicker(async () => assert.fail(), undefined, next, {
      nativeProvider: 'openai', nativeCatalog: nativeCatalog(gpt),
      resume: { id: threadId, parent: 'parent' }, handoff: async () => assert.fail(),
    })
    await assert.rejects(picker.receive('client', { id: 1, method: 'thread/resume', params: { threadId, ...extra } }))
  }
})

async function nativeFixture(catalog, initial, provider, visible, state) {
  const calls = []
  const picker = new CodexPicker(async op => op === 'status' ? state : calls.push(op), undefined, initial, {
    nativeProvider: 'openai', nativeCatalog: catalog,
    handoff: async (id, model) => calls.push([id, model]),
  })
  const client = message => picker.receive('client', message)
  const server = message => picker.receive('server', message)
  await client({ id: 1, method: 'thread/start', params: { ephemeral: false } })
  await server({ id: 1, result: { thread: { id: threadId, ephemeral: false, modelProvider: provider },
    model: initial ?? catalog.data.find(row => row.isDefault).model, modelProvider: provider } })
  const list = async () => {
    await client({ id: 2, method: 'model/list' })
    await server({ id: 2, result: { data: visible.map(model => ({ model, hidden: false })) } })
  }
  await list()
  const select = async model => {
    await client({ ...update, params: choice(model) })
    await server(ok(3))
    await server({ ...effective, params: { threadId, threadSettings: { modelProvider: provider, model } } })
    await client({ ...save, params: { edits: [{ keyPath: 'model', value: model }, save.params.edits[1]] } })
    return server(saved)
  }
  return { calls, client, list, select }
}

test('native model changes stay on OpenAI and the next transfer names the active model', async () => {
  const models = Array.from({ length: 9 }, (_, i) => 'lab-model-' + i)
  const catalog = nativeCatalog(...models)
  catalog.data.reverse()
  const f = await nativeFixture(catalog, undefined, 'openai', [...models, next])
  assert.equal(await f.select(models[8]), undefined)
  assert.deepEqual(f.calls, [])
  await f.list()
  const form = await f.select(next)
  assert.match(form.params.message, /OpenAI \(lab-model-8\).*CheaperInference/)
  assert.deepEqual(f.calls, [])
  await f.client({ id: form.id, result: { action: 'accept', content: { share: 'Share context' } } })
  assert.deepEqual(f.calls, [[threadId, next]])
})

test('returning to a non-default native model revokes OMB only after consent', async () => {
  const f = await nativeFixture(nativeCatalog('lab-a', 'lab-b'), next, 'omb', ['lab-b'])
  const form = await f.select('lab-b')
  assert.match(form.params.message, /OpenAI \(lab-b\).*new thread/)
  assert.deepEqual(f.calls, ['codex-start'])
  await f.client({ id: form.id, result: { action: 'accept', content: { share: 'Share context' } } })
  assert.deepEqual(f.calls, ['codex-start', 'codex-leave', [threadId, 'lab-b']])
})

test('a mixed picker cannot promote hidden, injected or stale IDs to native destinations', async () => {
  for (const id of ['hidden', 'invented', gpt]) {
    const catalog = nativeCatalog('lab-a', 'hidden')
    catalog.data[1].hidden = true
    const f = await nativeFixture(catalog, next, 'omb', [id])
    catalog.data.push(...nativeCatalog(id).data)
    await assert.rejects(f.select(id), /Unverified/)
    assert.deepEqual(f.calls, ['codex-start'])
  }
})

test('native discovery rejects incomplete, ambiguous or unsafe provider catalogs', () => {
  const row = nativeCatalog('lab-a').data[0]
  for (const catalog of [undefined, nativeCatalog(), nativeCatalog(next), nativeCatalog('bad\nname'),
    nativeCatalog('duplicate', 'duplicate'), { data: [row], nextCursor: 'more' },
    { data: [{ ...row, id: 'alias' }] }, { data: [{ ...row, hidden: true }] },
    { data: [{ ...row, isDefault: false }] }, { data: [row, ...nativeCatalog('other').data] }]) {
    assert.throws(() => new CodexPicker(async () => assert.fail(), undefined, next, {
      nativeProvider: 'openai', nativeCatalog: catalog, handoff: async () => assert.fail(),
    }), /Unverified/)
  }
})

test('transfer consent in the external picker names the exact regional destination', async () => {
  const model = 'omb/step-4/step-5'
  const state = { Providers: Array.from({ length: 18 }, () => ({})), Available: Array(18).fill(false) }
  state.Providers[13] = { Code: 'step-4', Variant: 'api', Models: ['step-5'] }
  state.Available[13] = true
  const f = await nativeFixture(nativeCatalog(gpt), 'omb/step-3/step-5', 'omb', [model], state)
  const form = await f.select(model)
  assert.match(form.params.message, /Retired.*step-3.* to StepFun · International API · step-5\?/)
  assert.deepEqual(f.calls, ['codex-start', 'codex-prepare'])
  await f.client({ id: form.id, result: { action: 'accept', content: { share: 'Share context' } } })
  assert.deepEqual(f.calls, ['codex-start', 'codex-prepare', 'codex-selection'])
})

test('Declining a custom provider transfer keeps the previous route without claiming it was retired', async () => {
  const first = 'omb/custom1/charlie'
  const picker = new CodexPicker(async op => op === 'status'
    ? { Providers: [{}, { Code: 'custom1', Name: 'Local', Models: ['charlie'] }] } : undefined, undefined, first)
  const client = m => picker.receive('client', m)
  const server = m => picker.receive('server', m)
  await client({ id: 1, method: 'thread/start', params: { ephemeral: false } })
  await server({ id: 1, result: { thread: { id: threadId, ephemeral: false }, modelProvider: 'omb', model: first } })
  await client({ id: 2, method: 'model/list' })
  await server({ id: 2, result: { data: [{ model: first }, { model: next }] } })
  await client(update)
  await server(ok(3))
  await server(effective)
  await client(save)
  const form = await server(saved)
  await client({ id: form.id, result: { action: 'decline' } })
  const { error } = await client(turn(next))
  assert.doesNotMatch(error.message, /retired|unavailable/i)
  assert.match(error.message, /sharing.*\/model.*charlie/i)
  assert.equal(picker.externalThread, undefined)
})
