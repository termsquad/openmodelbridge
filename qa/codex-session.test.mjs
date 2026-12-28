import test from 'node:test'
import assert from 'node:assert/strict'
import { PairedSession, TextHandoff } from '../dist/codex-session.js'

const text = value => [{ type: 'text', text: value }]
const model = 'omb/ci/vendor/model'
const accepted = { action: 'accept', content: { share: 'Share context' } }

async function fixture() {
  const sent = [], transfers = [], ops = []
  let time = 0
  const session = new PairedSession(
    (dest, msg) => sent.push({ dest, msg }),
    async (...args) => { transfers.push(args) },
    async op => { ops.push(op) },
    [{ id: model, model, hidden: false }],
    { thread: { id: 'secondary', ephemeral: false }, model, modelProvider: 'omb' }, () => time)
  const receive = session.receive.bind(session)
  await receive('client', { id: 1, method: 'thread/start', params: {} })
  await receive('native', { id: 1, result: { model: 'gpt', modelProvider: 'openai',
    thread: { id: 'primary', modelProvider: 'openai', ephemeral: false } } })
  async function select() {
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
