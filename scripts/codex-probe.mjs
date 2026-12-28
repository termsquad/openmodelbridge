// Disposable guest only. A fixed connectivity check outside the npm package.
import { writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { codexModels, codexWorkspacePolicy } from '../dist/codex.js'
import { externalServer } from '../dist/codex-linux.js'
import { CodexPicker } from '../dist/codex-picker.js'
import { control, guard } from '../dist/runtime.js'

let stage = 'profile validation'

function verify(ok) {
  if (!ok) throw Error()
}

async function probe(binary, model, check) {
  const profile = process.env.CODEX_HOME
  const catalog = profile + '/models.json'
  const entry = {
    slug: model, display_name: model, priority: 1, description: 'Private connectivity check',
    visibility: 'list', supported_in_api: true, shell_type: 'unified_exec',
    base_instructions: 'Respond with text only.', input_modalities: ['text'],
    default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'medium', description: 'Default' }],
    support_verbosity: false, supports_reasoning_summary_parameter: false,
    truncation_policy: { mode: 'tokens', limit: 10000 }, experimental_supported_tools: [],
  }
  const opts = { flag: 'wx', mode: 0o600 }
  writeFileSync(catalog, JSON.stringify({ models: [entry] }), opts)
  writeFileSync(profile + '/config.toml', `
model = ${JSON.stringify(model)}
model_catalog_json = ${JSON.stringify(catalog)}
model_provider = "omb"
check_for_update_on_startup = false
web_search = "disabled"
approval_policy = { granular = { sandbox_approval = false, rules = false, mcp_elicitations = false, request_permissions = false, skill_approval = false } }
${codexWorkspacePolicy(binary)}
[model_providers.omb]
name = "OpenModelBridge"
base_url = "http://127.0.0.1:19011/v1"
wire_api = "responses"
supports_websockets = false
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
`, opts)

  const picker = new CodexPicker(control, undefined, model)
  stage = 'isolated startup'
  const server = externalServer(binary, picker)
  const lines = createInterface({ input: server.stdout })
  const stream = lines[Symbol.asyncIterator]()
  const timeout = setTimeout(() => server.kill(), 90000)
  let id = 0
  async function incoming() {
    const { value, done } = await stream.next()
    verify(!done)
    const msg = JSON.parse(value)
    verify(!msg.error && !(msg.id != null && msg.method))
    await picker.receive('server', msg)
    return msg
  }
  async function call(method, params) {
    stage = method
    const msg = { method, params, id: ++id }
    await picker.receive('client', msg)
    server.stdin.write(JSON.stringify(msg) + '\n')
    for (;;) {
      const reply = await incoming()
      if (reply.id === id) return reply.result
    }
  }
  try {
    await call('initialize', { clientInfo: { name: 'omb_check', version: '1.0' } })
    server.stdin.write('{"method":"initialized"}\n')
    const catalog = await call('model/list', {})
    stage = 'catalog validation'
    verify(catalog.data.some(row => row.model === model && !row.hidden))
    if (check) return
    const start = await call('thread/start', { modelProvider: 'omb', model, ephemeral: false })
    const threadId = start.thread.id
    const result = await call('turn/start', { threadId, input: [{ type: 'text', text: 'Reply with exactly OMB_OK' }] })
    stage = 'answer verification'
    let text = ''
    for (;;) {
      const { method, params } = await incoming()
      if (method === 'item/agentMessage/delta') {
        verify(params.threadId === threadId && params.turnId === result.turn.id)
        text += params.delta
        verify(text.length <= 1024)
      } else if (method === 'turn/completed') {
        verify(params.threadId === threadId && params.turn.id === result.turn.id &&
          params.turn.status === 'completed' && text.trim() === 'OMB_OK')
        return
      }
    }
  } finally {
    clearTimeout(timeout)
    lines.close()
    server.stdin.end()
    server.kill()
  }
}

async function main() {
  guard()
  const [, , mode, binary] = process.argv
  if (mode === '--ready') {
    stage = 'gateway startup'
    for (let i = 0; i < 50; i++) {
      try {
        await control('status')
        return
      } catch {
        await wait(100)
      }
    }
    throw Error()
  }
  if (mode === '--check') {
    await probe(binary, 'omb/ci/preflight', true)
    console.log('PASS isolated Codex preflight. No key or inference used.')
    return
  }
  verify(mode === '--run' && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY)
  const models = codexModels(await control('status')).map(row => row.model)
  verify(models.length > 0 && models.every(id => /^omb\/ci\/[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,139}$/.test(id)))
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  let model
  try {
    models.forEach((id, i) => console.log(i + 1, id.slice(7)))
    const choice = await terminal.question('CheaperInference model number (Enter to cancel): ')
    if (!choice) return console.log('Canceled. No inference sent.')
    verify(/^[1-9][0-9]*$/.test(choice) && Number(choice) <= models.length)
    model = models[Number(choice) - 1]
    console.log('One paid request to ' + model + '. Up to 64 output tokens. No tools or history.')
    if (await terminal.question('Send the fixed connectivity check? [yes/no] ') !== 'yes')
      return console.log('Canceled. No inference sent.')
  } finally {
    terminal.close()
  }
  await probe(binary, model, false)
  console.log('PASS Codex received the expected reply from CheaperInference.')
}

main().catch(() => {
  console.error('Check failed during ' + stage + '. No automatic retry. A dispatched request may have incurred a charge.')
  process.exitCode = 1
})
