import test from 'node:test'
import assert from 'node:assert/strict'
import { PairedSession, TextHandoff } from '../dist/codex-session.js'
import { projectHistory } from '../dist/codex-resume.js'
import { codes } from '../dist/config.js'
import { destination } from '../dist/codex-picker.js'

const text = value => [{ type: 'text', text: value }]
const model = 'omb/ci/vendor/model'
const accepted = { action: 'accept', content: { share: 'Share context' } }

test('developer tool declarations stay local on live handoff and verified resume', async () => {
  const declaration = { type: 'additional_tools', id: 'local', role: 'developer', tools: [{ name: 'local_only' }] }
  const h = new TextHandoff()
  h.start(text('question'))
  h.raw(declaration)
  h.item({ type: 'agentMessage', text: 'answer' })
  h.complete('completed')
  const record = payload => JSON.stringify({ type: 'response_item', payload })
  await h.deliver(async items => {
    assert.deepEqual(items.map(i => i.role), ['user', 'assistant'])
    const lines = [declaration, ...items].map(record).join('\n')
    new TextHandoff().restore(projectHistory(lines, 2), h.receipt())
  })
  for (const bad of [{ role: 'assistant' }, { tools: {} }, { call_id: 'a' }, { output: 'extra' }]) {
    const item = { ...declaration, ...bad }
    const other = new TextHandoff()
    other.start(text('question'))
    other.raw(item)
    other.item({ type: 'agentMessage', text: 'answer' })
    other.complete('completed')
    assert.equal(other.ready, false)
    assert.throws(() => projectHistory(record(item), 2))
  }
})

test('completed patches and terminal input survive verified history without becoming new commands', async () => {
  for (const [kind, name, args] of [
    ['custom_tool_call', 'apply_patch', { input: '*** Begin Patch\n*** End Patch' }],
    ['function_call', 'apply_patch', { arguments: '{"input":"patch"}' }],
    ['function_call', 'write_stdin', { arguments: '{"session_id":1,"chars":"y"}' }],
  ]) {
    const call = { type: kind, name, ...args, call_id: 'p' }
    const done = { type: name === 'apply_patch' ? 'fileChange' : 'commandExecution',
      status: 'completed', exitCode: 0, id: 'p' }
    const output = { type: kind + '_output', call_id: 'p', output: 'ok' }
    for (const fault of ['', 'failed', 'mismatch', 'wrong-kind', 'namespace']) {
      const h = new TextHandoff()
      h.start(text('change'))
      h.raw(fault === 'namespace' ? { ...call, namespace: 'other' } : call)
      h.item(fault === 'failed' ? { ...done, status: 'failed' } : fault === 'mismatch' ? { ...done, id: 'q' } : done)
      h.raw(fault === 'wrong-kind' ? { ...output, type: kind === 'function_call'
        ? 'custom_tool_call_output' : 'function_call_output' } : output)
      h.item({ type: 'agentMessage', text: 'done' })
      h.complete('completed')
      assert.equal(h.ready, !fault)
      if (!fault) await h.deliver(async items => {
        assert.deepEqual(items.slice(1, -1), [call, output])
        const lines = items.map(payload => JSON.stringify({ type: 'response_item', payload })).join('\n')
        new TextHandoff().restore(projectHistory(lines, 4), h.receipt())
      })
    }
  }
})

test('Code Mode needs a single successful nested command and matching visible output', async () => {
  const call = { type: 'custom_tool_call', name: 'exec', input: 'text(await tools.exec_command({cmd:"pwd"}))', call_id: 'p' }
  const command = { type: 'commandExecution', id: 'inner', status: 'completed', exitCode: 0, aggregatedOutput: 'fixture\n' }
  const result = { type: 'custom_tool_call_output', call_id: 'p', output: 'Output:\nfixture\n' }
  for (const fault of ['', 'failed', 'missing', 'parallel', 'twice', 'mismatch', 'orphan', 'hidden', 'image']) {
    const h = new TextHandoff()
    h.start(text('read'))
    h.raw(call)
    if (fault === 'parallel') h.raw({ ...call, call_id: 'other' })
    if (fault !== 'missing') h.item({ ...command, exitCode: fault === 'failed' ? 1 : 0,
      aggregatedOutput: fault === 'hidden' ? null : command.aggregatedOutput })
    if (fault === 'twice') h.item({ ...command, id: 'second' })
    h.raw({ ...result, call_id: fault === 'orphan' ? 'other' : 'p', output: fault === 'mismatch' ? 'notfixture' :
      [{ type: fault === 'image' ? 'input_image' : 'input_text', text: 'Output:' }, { type: 'input_text', text: 'fixture\n' }] })
    h.item({ type: 'agentMessage', text: 'done' })
    h.complete('completed')
    assert.equal(h.ready, !fault, fault)
    if (!fault) await h.deliver(async items => assert.deepEqual(items.slice(1, -1), [call, result]))
  }
})

test('long histories transfer in complete turns and cannot retry a partial injection', async () => {
  const h = new TextHandoff()
  for (let n = 0; n < 300; n++) {
    h.start(text(String(n)))
    h.item({ type: 'agentMessage', text: 'a'.repeat(5000) })
    h.complete('completed')
  }
  const rows = []
  await h.deliver(async items => {
    assert.ok(Buffer.byteLength(JSON.stringify(items)) <= 2 ** 20)
    assert.equal(items[0].role, 'user')
    assert.equal(items.at(-1).role, 'assistant')
    rows.push(...items)
  })
  assert.equal(rows.length, 600)
  const restored = new TextHandoff()
  restored.restore(rows, h.receipt())
  let attempts = 0
  await assert.rejects(restored.deliver(async () => { if (++attempts === 2) throw Error() }))
  await assert.rejects(restored.deliver(async () => { attempts++ }))
  assert.equal(attempts, 2)
})

async function fixture(models = [model], state) {
  const sent = [], transfers = [], ops = []
  let time = 0
  const session = new PairedSession(
    (dest, msg) => sent.push({ dest, msg }),
    async (...args) => { transfers.push(args) },
    async op => { if (op === 'status') return state; ops.push(op) },
    models.map(model => ({ id: model, model, hidden: false, displayName: 'stale picker label' })),
    { thread: { id: 'secondary', ephemeral: false }, model: models[0], modelProvider: 'omb' }, () => time)
  const receive = session.receive.bind(session)
  await receive('client', { id: 1, method: 'thread/start', params: {} })
  await receive('native', { id: 1, result: { model: 'gpt', modelProvider: 'openai',
    thread: { id: 'primary', modelProvider: 'openai', ephemeral: false } } })
  async function select(model = models[0]) {
    await receive('client', { id: 2, method: 'model/list' })
    await receive('native', { id: 2, result: { data: [{ id: 'gpt', model: 'gpt', hidden: false, isDefault: true }] } })
    await receive('client', { id: 3, method: 'thread/settings/update', params: {
      threadId: 'primary', model, collaborationMode: { settings: { model } },
    } })
    await receive('external', { id: 3, result: {} })
    assert.equal(sent.at(-1).msg.id, 3)
    await receive('external', { method: 'thread/settings/updated', params: {
      threadId: 'secondary', threadSettings: { modelProvider: 'omb', model },
    } })
    assert.equal(sent.at(-1).msg.method, 'mcpServer/elicitation/request')
    return sent.at(-1).msg.id
  }
  const turn = () => receive('client', { id: 4, method: 'turn/start',
    params: { threadId: 'primary', input: text('message'), metadata: 'private' } })
  return { sent, ops, transfers, session, receive, turn, select, expire() { time = 30000 } }
}

test('an interrupted external turn cannot cross providers on the same thread', async () => {
  const other = 'omb/cc/other'
  const f = await fixture([model, other])
  await f.receive('client', { id: await f.select(), result: accepted })
  await f.turn()
  await f.receive('external', { id: 4, result: { turn: { id: 'interrupted' } } })
  await f.receive('external', { method: 'turn/completed', params: {
    threadId: 'secondary', turn: { id: 'interrupted', status: 'interrupted' },
  } })
  await f.receive('client', { id: 5, method: 'model/list' })
  await f.receive('native', { id: 5, result: { data: [{ id: 'gpt', model: 'gpt', hidden: false, isDefault: true }] } })
  await f.receive('client', { id: 6, method: 'thread/settings/update', params: {
    threadId: 'primary', model: other, collaborationMode: { settings: { model: other } },
  } })
  assert.equal(f.sent.at(-1).dest, 'client')
  assert.match(f.sent.at(-1).msg.error.message, /incomplete turn/)
  assert.deepEqual(f.ops, ['codex-start'])
})

test('declining or expiring a selection blocks inference and retains native history', async () => {
  for (const expired of [false, true]) {
    const f = await fixture()
    const id = await f.select()
    if (expired) f.expire()
    await f.receive('client', { id, result: expired ? accepted : { action: 'decline' } })
    await f.turn()
    assert.equal(f.sent.at(-1).dest, 'client')
    assert.match(f.sent.at(-1).msg.error.message, /Turn not sent/)
    assert.equal(f.session.externalThread, undefined)
    assert.deepEqual(f.ops, [])
    assert.deepEqual(f.transfers, [])
  }
})

test('handoff requires a matching confirmation and enables the relay only during the approved turn', async () => {
  const f = await fixture()
  await f.receive('client', { id: await f.select(), result: accepted })
  assert.deepEqual(f.ops, ['codex-start'])
  assert.equal(f.session.externalThread, undefined)
  await f.turn()
  assert.equal(f.session.externalThread, 'secondary')
  assert.deepEqual(f.sent.at(-1), { dest: 'external', msg: { id: 4, method: 'turn/start',
    params: { threadId: 'secondary', input: text('message') } } })
  await assert.rejects(f.receive('native', { id: 4, result: { turn: { id: 'wrong' } } }))
  assert.equal(f.session.externalThread, undefined)
  await f.session.close()
  assert.deepEqual(f.ops, ['codex-start', 'codex-leave'])
})

test('refreshing the mixed picker during consent never asks OpenAI for the companion provider', async () => {
  const f = await fixture()
  const id = await f.select()
  await f.receive('client', { id: 8, method: 'model/list', params: { modelProvider: 'omb', limit: 1000 } })
  assert.deepEqual(f.sent.at(-1), { dest: 'native', msg: { id: 8, method: 'model/list',
    params: { modelProvider: 'openai', limit: 1000 } } })
  await f.receive('native', { id: 8, result: { data: [{ id: 'gpt', model: 'gpt', hidden: false, isDefault: true }] } })
  assert.deepEqual(f.sent.at(-1).msg.result.data.map(row => row.model), ['gpt', model])
  assert.deepEqual(f.ops, [])
  await f.receive('client', { id, result: accepted })
  assert.deepEqual(f.ops, ['codex-start'])
  await f.receive('client', { id: 9, method: 'model/list', params: { modelProvider: 'other' } })
  assert.equal(f.sent.at(-1).dest, 'client')
  assert.ok(f.sent.at(-1).msg.error)
})

test('a stale confirmation cannot grant access to the external provider', async () => {
  const f = await fixture()
  await assert.rejects(f.receive('client', { id: (await f.select()) + 'x', result: accepted }))
  assert.deepEqual(f.ops, [])
})

test('only completed visible messages cross once, in order', async () => {
  const history = new TextHandoff()
  const deliveries = []
  for (const n of [1, 2]) {
    history.start(text('question ' + n))
    history.item({ type: 'reasoning', text: 'private' })
    history.item({ type: 'agentMessage', text: 'answer ' + n })
    history.complete('completed')
  }
  for (let i = 0; i < 2; i++) await history.deliver(async items => deliveries.push(items))
  assert.equal(deliveries.length, 1)
  assert.deepEqual(deliveries[0].map(item => [item.role, item.content[0].text]), [
    ['user', 'question 1'], ['assistant', 'answer 1'], ['user', 'question 2'], ['assistant', 'answer 2'],
  ])
})

test('resume verifies persisted items against the original transfer across multiple switches', async () => {
  const history = new TextHandoff()
  const original = []
  for (const n of [1, 2]) {
    history.start(text('question ' + n))
    history.item({ type: 'agentMessage', text: 'answer ' + n })
    history.complete('completed')
    await history.deliver(async items => original.push(...items))
  }
  const receipt = history.receipt()
  assert.equal(receipt.count, 4)
  assert.doesNotMatch(JSON.stringify(receipt), /question|answer/)
  for (const rows of [original.slice(1), original.slice().reverse(), [...original, original[0]]])
    assert.throws(() => new TextHandoff().restore(rows, receipt))
  const restored = new TextHandoff()
  const record = payload => JSON.stringify({ type: 'response_item', payload })
  const lines = [
    record({ type: 'message', role: 'developer', content: [] }),
    record({ type: 'reasoning', encrypted_content: 'opaque' }),
    ...original.map(v => record({ ...v, internal_chat_message_metadata_passthrough: { private: true } })),
  ].join('\n')
  restored.restore(projectHistory(lines, 4), receipt)
  await restored.deliver(async rows => assert.deepEqual(rows, original))
  assert.throws(() => projectHistory(lines + '\n{"type":"compacted"}', 4))
  assert.throws(() => projectHistory(record({ type: 'custom_tool_call' }), 4))
})

test('completed command history preserves exact arguments and output without metadata', async () => {
  const command = { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"cat input.txt"}', call_id: 'a' }
  const result = { type: 'function_call_output', call_id: 'a', output: 'file contents' }
  const completed = { type: 'commandExecution', id: 'a', status: 'completed', exitCode: 0 }
  for (const events of [[command, completed, result], [command], [command, result], [result, command, completed],
    [command, completed, result, result], [command, completed, { ...result, call_id: 'x' }],
    [command, { ...completed, status: 'failed' }, result], [{ ...command, name: 'unknown' }, completed, result]]) {
    const h = new TextHandoff()
    h.start(text('read'))
    for (const event of events)
      if (event.type === 'commandExecution') h.item(event)
      else h.raw({ ...event, internal_chat_message_metadata_passthrough: { private: true } })
    h.item({ type: 'agentMessage', text: 'done' })
    h.complete('completed')
    if (events.length === 3 && events[0] === command && events[1] === completed && events[2] === result) {
      assert.equal(h.ready, true)
      await h.deliver(async items => assert.deepEqual(items.slice(1, -1), [command, result]))
    } else assert.equal(h.ready, false)
  }
})

test('resume distinguishes Codex context from actual prompts and transferred messages', () => {
  const event = (type, fields = {}) => ({ type: 'event_msg', payload: { type, ...fields } })
  const response = value => ({ type: 'response_item', payload: {
    type: 'message', role: 'user', content: [{ type: 'input_text', text: value }],
  } })
  const lines = [
    response('transferred'),
    event('task_started', { turn_id: 'turn' }),
    response('workspace metadata'),
    response('submitted'),
    { type: 'response_item', payload: { type: 'message', role: 'assistant',
      content: [{ type: 'output_text', text: 'answer' }] } },
    event('task_complete', { turn_id: 'turn' }),
  ].map(v => JSON.stringify(v))
  assert.deepEqual(projectHistory(lines.join('\n'), 4).map(v => v.content[0].text), ['transferred', 'submitted', 'answer'])
  assert.throws(() => projectHistory(lines.slice(0, -1).join('\n'), 4))
})

test('unsafe or incomplete turns cannot be silently omitted from a transfer', async () => {
  for (const kind of ['interrupted', 'image', 'tool', 'over-limit']) {
    const history = new TextHandoff()
    history.start(kind === 'image' ? [{ type: 'image' }] : text('input'))
    if (kind === 'tool') history.item({ type: 'commandExecution' })
    history.item({ type: 'agentMessage', text: kind === 'over-limit' ? 'x'.repeat(2 ** 20) : 'response' })
    history.complete(kind === 'interrupted' ? 'interrupted' : 'completed')
    assert.equal(history.ready, false)
    await assert.rejects(history.deliver(async () => assert.fail()))
  }
})

test('transfer consent identifies access, region and retired routes by exact code', async () => {
  const state = { Providers: codes.map(() => ({})), Available: codes.map(() => false) }
  const native = new Set(['gpt'])
  for (const [prefix, variant, modelId, label] of [
    ['step', '', 'step-5', 'StepFun · International Step Plan · step-5'],
    ['step', 'api', 'step-5', 'StepFun · International API · step-5'],
    ['step', 'china-api', 'step-5', 'StepFun · China API · step-5'],
    ['mimo', 'europe', 'mimo-v2.6-pro', 'Xiaomi MiMo Token Plan · Europe · mimo-v2.6-pro'],
    ['mimo', 'singapore', 'mimo-v2.6-pro', 'Xiaomi MiMo Token Plan · Singapore · mimo-v2.6-pro'],
    ['kimi', 'china', 'k3', 'Kimi Code · China · k3'],
    ['zai', '', 'glm-5.4', 'Z.AI GLM Coding Plan · International · glm-5.4'],
  ]) {
    const slot = codes.indexOf(prefix)
    state.Providers[slot] = { Code: prefix + '-2', Variant: variant, Models: [modelId] }
    state.Available[slot] = true
    const id = 'omb/' + prefix + '-2/' + modelId
    assert.equal(destination(id, native, state), label)
    const retired = destination('omb/' + prefix + '-1/' + modelId, native, state)
    assert.match(retired, new RegExp('Retired.*' + prefix + '-1'))
    assert.ok(!retired.includes(label.split(' · ')[1]))
  }
  assert.equal(destination('gpt', native, state), 'OpenAI (gpt)')
  assert.equal(destination('omb/custom7/vendor/model', native, state), 'Custom Provider · Retired (custom7) · vendor/model')
  assert.equal(destination('omb/step-3/step-5', native), 'StepFun · Retired or unavailable (step-3) · step-5')
})

test('transfer consent gates region, access and custom instance changes', async () => {
  for (const [prefix, from, to, id, first, second] of [
    ['step', '', 'api', 'step-5', 'StepFun · International Step Plan · step-5', 'StepFun · International API · step-5'],
    ['mimo', 'china', 'europe', 'mimo-v2.6-pro', 'Xiaomi MiMo Token Plan · China · mimo-v2.6-pro', 'Xiaomi MiMo Token Plan · Europe · mimo-v2.6-pro'],
    ['custom', '', '', 'vendor/model', 'Local (custom1) · vendor/model', 'Local (custom2) · vendor/model'],
  ]) {
    const state = { Providers: codes.map(() => ({})), Available: codes.map(() => false) }
    const custom = prefix === 'custom'
    const slot = custom ? codes.length : codes.indexOf(prefix)
    const configure = (index, variant) => {
      const code = prefix + (custom ? '' : '-') + index
      const i = slot + (custom ? index - 1 : 0)
      state.Providers[i] = { Code: code, Variant: variant, Models: [id],
        ...(custom && { Name: 'Local', Base: 'https://private.example/v1' }) }
      state.Available[i] = true
      return 'omb/' + code + '/' + id
    }
    const a = configure(1, from)
    const b = custom ? configure(2, to) : 'omb/' + prefix + '-2/' + id
    const f = await fixture([a, b], state)
    const initial = await f.select(a)
    assert.ok(f.sent.at(-1).msg.params.message.includes(' to ' + first + '?'))
    await f.receive('client', { id: initial, result: accepted })
    if (!custom) configure(2, to)
    const prompt = await f.select(b)
    const { message, requestedSchema } = f.sent.at(-1).msg.params
    assert.ok(message.includes(' to ' + second + '?'), message)
    if (custom) assert.ok(message.includes('from ' + first + ' to '), message)
    else {
      assert.match(message, new RegExp('from .*Retired.*' + prefix + '-1.* to '))
      assert.ok(!message.split(' to ')[0].includes(second))
    }
    assert.doesNotMatch(message, /private\.example|stale picker label/)
    assert.equal(requestedSchema.properties.share.default, 'Do not share')
    assert.deepEqual(f.ops, ['codex-start', 'codex-prepare'])
    assert.equal(f.session.externalThread, undefined)
    await f.receive('client', { id: prompt, result: { action: 'accept', content: { share: 'Do not share' } } })
    assert.deepEqual(f.ops, ['codex-start', 'codex-prepare', 'codex-cancel'])
    assert.equal(f.session.terminal.model, a)
    assert.deepEqual(f.transfers, [])
  }
})
