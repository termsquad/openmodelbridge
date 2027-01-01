import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexControls } from '../dist/codex-controls.js'

function setup(size = 5) {
  let clock = 0
  const sent = [], ops = []
  const session = { thread: 'primary', model: 'gpt', idle: true }
  const state = { Available: [false, true], Providers: Array.from({ length: size }, () => ({ Models: ['a'] })) }
  const controls = new CodexControls(() => session, m => sent.push(m), async (op, fields) => {
    ops.push([op, fields?.Slot])
    return state
  }, async () => { ops.push(['sync']) }, () => clock)
  const command = command => controls.client({ method: 'thread/shellCommand', id: 1,
    params: { command, threadId: 'primary' } })
  const answer = choice => controls.client({ id: sent.at(-1).id, result: { action: 'accept', content: { choice } } })
  return { controls, command, answer, sent, session, ops, advance(n) { clock += n } }
}

test('the local provider menu binds shared changes to a fresh confirmation', async () => {
  for (const decision of ['Confirm', 'Cancel', 'expired', 'busy']) {
    const f = setup()
    assert.equal(await f.command('omb providers'), true)
    assert.deepEqual(f.sent.slice(1, 3).map(m => m.method), ['turn/started', 'turn/completed'])
    assert.equal(f.sent[1].params.turn.id, f.sent[2].params.turn.id)
    assert.deepEqual(f.sent[2].params.turn.items, [])
    assert.match(f.sent.at(-1).params.message, /CheaperInference/)
    await f.answer('CheaperInference')
    await f.answer('Disconnect')
    assert.match(f.sent.at(-1).params.message, /Claude Code and Codex/)
    const id = f.sent.at(-1).id
    if (decision === 'expired') f.advance(31000)
    if (decision === 'busy') f.session.idle = false
    await f.answer(decision === 'Cancel' ? 'Cancel' : 'Confirm')
    assert.deepEqual(f.ops.map(([op]) => op), decision === 'Confirm'
      ? ['status', 'disconnect', 'sync', 'status'] : ['status'])
    if (decision === 'Confirm') assert.equal(f.ops[1][1], 1)
    await f.controls.client({ id, result: { action: 'accept', content: { choice: 'Confirm' } } })
    assert.ok(f.ops.length <= 4)
  }
})

test('only explicit local shell commands work, never prompts or untrusted strings', async () => {
  const f = setup()
  assert.equal(await f.controls.client({ method: 'turn/start', params: { input: 'omb providers' } }), false)
  assert.equal(await f.command('pwd'), false)
  assert.equal(await f.command('omb providers ; echo private'), true)
  assert.doesNotMatch(JSON.stringify(f.sent), /private/)
  assert.deepEqual(f.ops, [])
})

test('speed is local to the model and a completed, timed, text-only turn', async () => {
  for (const fault of ['', 'short', 'tool', 'failed', 'switch']) {
    const f = setup()
    const emit = (method, extra) => f.controls.observe({ method, params: { threadId: 'primary', turnId: 't', ...extra } })
    emit('turn/started', { turn: { id: 't' } })
    if (fault === 'tool') emit('item/completed', { item: { type: 'commandExecution' } })
    emit('item/agentMessage/delta')
    f.advance(fault === 'short' ? 100 : 500)
    emit('item/agentMessage/delta')
    emit('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 10, cachedInputTokens: 2,
      outputTokens: 25, reasoningOutputTokens: 0 } } })
    emit('turn/completed', { turn: { id: 't', status: fault === 'failed' ? 'failed' : 'completed' } })
    if (fault === 'switch') f.session.model = 'omb/ci/test'
    await f.command('omb status')
    const message = f.sent.at(-1).params.message
    if (!fault) assert.match(message, /50 TPS.*20% cache.*10 tokens in \/ 25 tokens out/)
    else assert.doesNotMatch(message, /TPS/)
    assert.deepEqual(f.ops, [])
  }
})

test('provider pages expose later entries without accepting unlisted choices', async () => {
  const f = setup(18)
  await f.command('omb providers')
  assert.match(f.sent.at(-1).params.message, /CheaperInference/)
  for (const name of ['OpenDesign', 'Kimi Code', 'StepFun', 'Wafer Serverless']) {
    await f.answer('More providers')
    assert.ok(f.sent.at(-1).params.message.includes(name))
  }
  await f.answer('Wafer Serverless')
  await f.answer('Refresh')
  assert.deepEqual(f.ops, [['status', undefined], ['refresh', 17], ['sync'], ['status', undefined]])
})
