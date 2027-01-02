// Codex owns the terminal, the picker and all turn input.
import { existsSync, realpathSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import { accountBuild } from '../dist/target.js'
import { codexModels, codexWorkspacePolicy } from '../dist/codex.js'
import { connectExecutor } from '../dist/codex-executor.js'
import { externalServer, nativeCommand } from '../dist/codex-linux.js'
import { PairedSession } from '../dist/codex-session.js'
import { CodexCheckpoint } from '../dist/codex-resume.js'
import { CodexPicker } from '../dist/codex-picker.js'
import { CodexControls } from '../dist/codex-controls.js'
import { integrationMode } from '../dist/launcher.js'
import { syncPicker } from '../dist/preferences.js'
import { control, ensure, guard } from '../dist/runtime.js'
import { codexGuest, selectProfile } from '../dist/platform.js'

const split = accountBuild && process.env.OMB_CODEX_SPLIT === '1'
const [, , mode, binary, fd, initial] = process.argv
guard()
if (!codexGuest && !accountBuild) process.exit(1)
const { WebSocketServer } = createRequire(import.meta.url)(accountBuild ? './ws/index.js' : 'ws')

if (split) process.once('SIGTERM', () => process.exit(1))
function controlsFor(session, socket) {
  return new CodexControls(() => session.terminal, m => socket.send(JSON.stringify(m)), control, async () => {
    if (accountBuild) {
      selectProfile()
      await syncPicker()
    }
  })
}

function profile(rows) {
  const models = rows.map(({ model, displayName, efforts, defaultEffort, context, legacy }, i) => ({
    slug: model, display_name: displayName, priority: i, description: 'OpenModelBridge',
    visibility: 'list', supported_in_api: true, shell_type: 'unified_exec',
    base_instructions: 'You are a coding assistant. Work with the user in the current workspace.',
    input_modalities: ['text'],
    ...(context ? { context_window: context } : {}),
    default_reasoning_level: defaultEffort ?? efforts?.[0] ?? (legacy ? 'medium' : 'none'),
    supported_reasoning_levels: (efforts?.length ? efforts : legacy ? ['medium'] : []).map(effort => ({
      effort, description: effort,
    })),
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
${integrationMode('codex-status-line') === 'on'
    ? 'tui.status_line = ["model", "context-remaining", "total-input-tokens", "total-output-tokens"]' : ''}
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
  profile([{ model, displayName: 'Preflight', legacy: true }])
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

const nativeHome = accountBuild && initial !== 'off:' ? process.env.HOME + '/.local/share/openmodelbridge-codex/native' : process.env.HOME + '/.codex'
const nativeEnv = { HOME: process.env.HOME, CODEX_HOME: nativeHome, LANG: 'C.UTF-8', TERM: process.env.TERM,
  PATH: '/usr/local/bin:/usr/bin:/bin' }

function authenticated() {
  if (!existsSync(nativeHome)) return false
  if (realpathSync(nativeHome) !== nativeHome) throw Error()
  const check = spawnSync(binary, ['login', 'status'], {
    cwd: nativeHome, env: nativeEnv, timeout: 10000, encoding: 'utf8',
  })
  const status = check.stdout + check.stderr
  if (check.status === 1 && status.includes('Not logged in')) return false
  if (check.status !== 0 || !status.includes('Logged in using ChatGPT')) throw Error()
  return true
}

async function pair(socket, initial) {
  let session, controls
  const servers = {}
  const pending = new Map()
  let queue = Promise.resolve()
  let closed = false
  function close() {
    if (closed) return
    closed = true
    for (const proc of Object.values(servers)) proc.kill()
    if (session) session.close().catch(() => {})
    socket.terminate()
  }
  socket.once('close', close)
  socket.once('error', close)
  function send(side, message) {
    if (closed) throw Error()
    const line = JSON.stringify(message)
    if (side === 'client') {
      controls.observe(message)
      socket.send(line)
    }
    else servers[side].stdin.write(line + '\n')
  }
  function rpc(side, method, params) {
    return new Promise((resolve, reject) => {
      const id = 'omb-local-' + randomUUID()
      const timer = setTimeout(() => { pending.delete(id); reject(Error()) }, 15000)
      timer.unref()
      pending.set(id, { side, resolve, reject, timer })
      send(side, { method, params, id })
    })
  }
  function receive(side, line) {
    if (closed) return
    try {
      const m = JSON.parse(line)
      if (typeof m.id === 'string' && m.id.startsWith('omb-local-')) {
        const call = pending.get(m.id)
        if (!call || call.side !== side || m.method) return close()
        clearTimeout(call.timer)
        pending.delete(m.id)
        if (m.error || !m.result) call.reject(Error())
        else call.resolve(m.result)
        return
      }
      if (!session && side === 'external' && m.method && m.id == null) return
      queue = queue.then(async () => {
        if (side === 'client' && await controls.client(m)) return
        await session.receive(side, m)
      }).catch(close)
    } catch { close() }
  }
  function attach(side, proc) {
    servers[side] = proc
    proc.once('exit', close)
    proc.once('error', close)
    proc.stdin.on('error', close)
    createInterface({ input: proc.stdout }).on('line', line => receive(side, line))
  }
  // Pause the TUI while the isolated companion initializes. Never send
  // account RPCs, account metadata or native configuration to that server.
  socket.pause()
  try {
    attach('external', externalServer(binary, { get externalThread() { return session?.externalThread } }, split))
    await rpc('external', 'initialize', { clientInfo: { name: 'openmodelbridge', version: '1.0' },
      capabilities: { experimentalApi: true } })
    send('external', { method: 'initialized' })
    const catalog = await rpc('external', 'model/list', { limit: 1000 })
    if (catalog.nextCursor) throw Error()
    const models = catalog.data.filter(m => !m.hidden && m.id === m.model && m.model.startsWith('omb/'))
    const external = await rpc('external', 'thread/start', { model: initial, modelProvider: 'omb',
      allowProviderModelFallback: false, ephemeral: false, experimentalRawEvents: true, cwd: process.cwd() })
    const checkpoint = accountBuild ? new CodexCheckpoint(nativeHome, process.argv[6]) : undefined
    session = new PairedSession(send, rpc, control, models, external, undefined, checkpoint)
    controls = controlsFor(session, socket)
    attach('native', nativeServer())
    socket.on('message', data => receive('client', data))
    socket.resume()
  } catch { close() }
}

function nativeServer() {
  const [cmd, ...args] = nativeCommand(binary, nativeHome, ['app-server', '--stdio'], initial !== 'off:', split)
  const proc = spawn(cmd, args, { env: nativeEnv, stdio: ['pipe', 'pipe', 'ignore', 'pipe'] })
  if (split) connectExecutor(proc, 3, binary, process.cwd())
  return proc
}

function observe() {
  const peer = new Socket({ fd: Number(fd), readable: true, writable: true })
  const server = createServer()
  const sockets = new WebSocketServer({ server, perMessageDeflate: false })
  sockets.once('connection', socket => {
    if (split && (initial === 'native:' || initial === 'off:')) {
      const proc = nativeServer()
      proc.once('exit', () => socket.terminate())
      proc.stdin.on('error', () => socket.terminate())
      socket.once('close', () => proc.stdin.end())
      socket.on('message', data => proc.stdin.write(JSON.stringify(JSON.parse(data.toString())) + '\n'))
      createInterface({ input: proc.stdout }).on('line', line => socket.send(line))
      return
    }
    if (initial.startsWith('paired:')) return pair(socket, initial.slice(7))
    const picker = new CodexPicker(control, undefined, initial)
    const controls = controlsFor(picker, socket)
    const proc = externalServer(binary, picker, split)
    let queue = Promise.resolve()
    function forward(side, line) {
      queue = queue.then(async () => {
        const m = JSON.parse(line)
        if (side === 'client' && await controls.client(m)) return
        const local = await picker.receive(side, m)
        if (local === false) return
        if (local && 'error' in local) return socket.send(JSON.stringify(local))
        if (side === 'server') {
          controls.observe(m)
          socket.send(line)
        }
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
    const signedIn = authenticated()
    if (!rows.length) {
      if (signedIn) process.exit(3)
      console.error('Connect a provider with omb before opening Codex.')
      process.exit(2)
    }
    profile(rows)
    process.stdout.write((signedIn ? 'paired:' : '') + rows[0].model)
  } else if (mode === 'native' && authenticated()) {
    const command = nativeCommand(binary, nativeHome, [], true)
    process.exit(spawnSync(command[0], command.slice(1), { env: nativeEnv, stdio: 'inherit' }).status ?? 1)
  } else process.exit(2)
} catch {
  console.error('Could not start the isolated Codex session.')
  process.exitCode = 1
}
