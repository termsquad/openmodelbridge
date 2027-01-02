import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from '../plugin/hooks/register.js'
import { bashAdmission } from '../dist/claude-executor.js'

const error = 'Exit code 1\nbwrap: Creating new namespace failed: nesting depth or /proc/sys/user/max_*_namespaces exceeded (ENOSPC)'
const input = { command: 'cat sample.txt', description: 'Read sample' }
const event = { tool_use_id: 'call_1', tool_name: 'Bash', tool_input: input, error, cwd: '/project',
  is_interrupt: false, hook_event_name: 'PostToolUseFailure', permission_mode: 'default' }
const request = { tool_use_id: event.tool_use_id, tool: 'Bash', ...input }

test('Only an exact, recent Bash failure admits one foreground call', () => {
  const gate = bashAdmission('/project')
  assert.equal(gate.consume(request), false)
  gate.record(event)
  assert.equal(gate.consume(request), true)
  assert.equal(gate.consume(request), false)
  for (const change of [{ command: 'id' }, { tool: 'Read' }, { dangerouslyDisableSandbox: true }]) {
    const gate = bashAdmission('/project')
    gate.record(event)
    assert.equal(gate.consume({ ...request, ...change }), false)
    assert.equal(gate.consume(request), false)
  }
  const stale = bashAdmission('/project')
  stale.record(event, 0)
  assert.equal(stale.consume(request, 15000), false)
})

test('Permission, policy, cancellation and unsupported inputs stay closed', () => {
  for (const change of [{ is_interrupt: true }, { hook_event_name: 'PreToolUse' }, { tool_name: 'Read' },
    { cwd: '/other' }, { permission_mode: 'bypassPermissions' }, { error: 'Permission denied' },
    { tool_input: { ...input, run_in_background: true } }, { tool_input: { ...input, timeout: -1 } }]) {
    const gate = bashAdmission('/project')
    gate.record({ ...event, ...change })
    assert.equal(gate.consume(request), false)
  }
  const gate = bashAdmission('/project')
  gate.record(event)
  gate.record(event)
  assert.equal(gate.consume(request), false)
})

test('Native Claude decisions precede any delegation and normal results pass through', async () => {
  let handler
  register((name, filter, fn) => {
    if (name === 'tool.call' && filter.tool === 'Bash') handler = fn
  })
  let calls = 0
  const $ = { process: { run: async (_, options) => {
    calls++
    assert.deepEqual(JSON.parse(options.stdin), request)
    return { exitCode: 0, stdout: JSON.stringify({ stdout: 'sample', stderr: '', code: 0 }) }
  } } }
  for (const r of [{ text: error }, { deny: 'No', isError: true, text: error }, { isError: true, text: 'Permission denied' }])
    assert.equal(await handler($, request, async () => r), r)
  assert.equal(calls, 0)
  const reply = await handler($, request, async () => ({ text: error, isError: true }))
  assert.equal(reply.result.stdout, 'sample')
  assert.equal(calls, 1)
})

test('Long foreground commands allow time for the approved worker and writeback', async () => {
  let handler
  register((name, filter, fn) => {
    if (name === 'tool.call' && filter.tool === 'Bash') handler = fn
  })
  for (const timeout of [undefined, 90000, 600000]) {
    let options
    const $ = { process: { run: async (_, opts) => { options = opts; return { exitCode: 1 } } } }
    await handler($, { ...request, timeout }, async () => ({ text: error, isError: true }))
    assert.equal(JSON.parse(options.stdin).timeout, timeout)
    assert.ok(options.timeoutMs >= (timeout ?? 120000) && options.timeoutMs <= 600000)
  }
})

test('An unknown failure, interrupted process or unavailable executor cannot report success', async () => {
  let handler
  register((name, filter, fn) => {
    if (name === 'tool.call' && filter.tool === 'Bash') handler = fn
  })
  const native = { text: error, isError: true }
  for (const result of [{ exitCode: 1 }, { exitCode: 0, stdout: '' },
    { exitCode: 0, stdout: '{"code":null}' }, { exitCode: 0, stdout: '{"code":1,"stderr":"failed"}' }]) {
    const $ = { process: { run: async () => result } }
    const r = await handler($, request, async () => native)
    assert.ok(r === native || r.deny)
  }
})

test('Native approval, not the mode name, admits supported foreground commands', () => {
  for (const permission_mode of ['manual', 'acceptEdits', 'auto']) {
    const gate = bashAdmission('/project')
    const options = { timeout: 10000, run_in_background: false }
    assert.equal(gate.consume({ ...request, ...options }), false)
    gate.record({ ...event, permission_mode, tool_input: { ...input, ...options } })
    assert.equal(gate.consume({ ...request, ...options }), true)
    assert.equal(gate.consume({ ...request, ...options }), false)
  }
  for (const permission_mode of ['plan', 'bypassPermissions', 'unknown']) {
    const gate = bashAdmission('/project')
    gate.record({ ...event, permission_mode })
    assert.equal(gate.consume(request), false)
  }
  const gate = bashAdmission('/project')
  gate.record({ ...event, tool_input: { ...input, timeout: 10000 } })
  assert.equal(gate.consume({ ...request, timeout: 15000 }), false)
})
