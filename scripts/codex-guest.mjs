// Private guest only. Codex owns the terminal, the picker and all turn input.
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { WebSocketServer } from 'ws'
import { codexModels, codexWorkspacePolicy } from '../dist/codex.js'
import { externalServer } from '../dist/codex-linux.js'
import { CodexPicker } from '../dist/codex-picker.js'
import { control, ensure, guard } from '../dist/runtime.js'
import { codexGuest } from '../dist/platform.js'

const [, , mode, binary, fd, initial] = process.argv
guard()
if (!codexGuest) process.exit(1)

function profile(rows) {
  const models = rows.map(({ model, displayName }, i) => ({
    slug: model, display_name: displayName, priority: i, description: 'OpenModelBridge',
    visibility: 'list', supported_in_api: true, shell_type: 'unified_exec',
    base_instructions: 'You are a coding assistant. Work with the user in the current workspace.',
    input_modalities: ['text'], default_reasoning_level: 'medium',
    supported_reasoning_levels: [{ effort: 'medium', description: 'Default' }],
    support_verbosity: false, supports_reasoning_summary_parameter: false,
    truncation_policy: { mode: 'tokens', limit: 10000 }, experimental_supported_tools: [],
  }))
  const home = process.env.CODEX_HOME
  const catalog = home + '/models.json'
  const opts = { flag: 'wx', mode: 0o600 }
  writeFileSync(catalog, JSON.stringify({ models }), opts)
  writeFileSync(home + '/config.toml', `
model = ${JSON.stringify(models[0].slug)}
model_catalog_json = ${JSON.stringify(catalog)}
model_provider = "omb"
check_for_update_on_startup = false
web_search = "disabled"
approval_policy = { granular = { sandbox_approval = false, rules = false, mcp_elicitations = false, request_permissions = false, skill_approval = false } }
${codexWorkspacePolicy(binary)}
[projects.${JSON.stringify(process.cwd())}]
trust_level = "trusted"
[model_providers.omb]
name = "OpenModelBridge"
base_url = "http://127.0.0.1:19011/v1"
wire_api = "responses"
supports_websockets = false
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
`, opts)
}

async function preflight() {
  const model = 'omb/ci/preflight'
  profile([{ model, displayName: 'Preflight' }])
  const server = externalServer(binary, new CodexPicker(control, undefined, model))
  const timer = setTimeout(() => server.kill(), 15000)
  try {
    server.stdin.write(JSON.stringify({ id: 1, method: 'initialize', params: {
      clientInfo: { name: 'omb_check', version: '1.0' },
    } }) + '\n')
    for await (const line of createInterface({ input: server.stdout })) {
      const msg = JSON.parse(line)
      if (msg.error) break
      if (msg.id === 1) server.stdin.write('{"method":"initialized"}\n{"method":"model/list","params":{},"id":2}\n')
      if (msg.id === 2 && msg.result.data.some(row => row.model === model && !row.hidden)) return
    }
    throw Error()
  } finally {
    clearTimeout(timer)
    server.stdin.end()
    server.kill()
  }
}

function observe() {
  const peer = new Socket({ fd: Number(fd), readable: true, writable: true })
  const server = createServer()
  const sockets = new WebSocketServer({ server, perMessageDeflate: false })
  sockets.once('connection', socket => {
    const picker = new CodexPicker(control, undefined, initial)
    const proc = externalServer(binary, picker)
    let queue = Promise.resolve()
    function forward(side, line) {
      queue = queue.then(async () => {
        const local = await picker.receive(side, JSON.parse(line))
        if (local === false) return
        if (local && 'error' in local) return socket.send(JSON.stringify(local))
        if (side === 'server') socket.send(line)
        else proc.stdin.write(line + '\n')
        if (local) socket.send(JSON.stringify(local))
      }).catch(() => process.exit(1))
    }
    socket.on('message', data => forward('client', data.toString()))
    createInterface({ input: proc.stdout }).on('line', line => forward('server', line))
    socket.once('close', () => proc.stdin.end())
    proc.once('exit', () => socket.terminate())
  })
  server.emit('connection', peer)
  peer.resume()
}

try {
  if (mode === 'observe') observe()
  else if (mode === 'preflight') {
    await ensure()
    await preflight()
  } else if (mode === 'catalog') {
    await ensure()
    const rows = codexModels(await control('catalog'))
    if (!rows.length) {
      console.error('Connect a provider with omb before opening Codex.')
      process.exit(2)
    }
    profile(rows)
    process.stdout.write(rows[0].model)
  } else process.exit(2)
} catch {
  console.error('Could not start the isolated Codex session.')
  process.exitCode = 1
}
