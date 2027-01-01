import {
  symlinkSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { preparePlugin } from './plugin.js'
import { checkVersion, installation, protocol } from './compatibility.js'
import { accountBuild } from './target.js'
import { codexBinary } from './codex-linux.js'
import { createInterface } from 'node:readline/promises'
import { emitKeypressEvents, type Key } from 'node:readline'
import { stdin, stdout } from 'node:process'
import { createHash } from 'node:crypto'
import { line, syncPicker, removing, statusCommand } from './preferences.js'
import {
  names, codes, providerEntries,
  providerSlot,
  providerStatus,
  externalSlots,
  readyLabel,
  merge,
  restore,
  type Settings,
  type Snapshot,
} from './config.js'
import { control, dir, ensure, json, run, settings, write } from './runtime.js'

import {
  checkPairShell,
  codexGuest,
  lockFile,
  privatePair,
  profileDir,
  selectProfile,
  profile,
  originalCLI,
  launcherPath,
  installLauncher,
  linkClient,
  removeLauncher,
  checkLauncher,
  checkPlatform,
  checkCredentialMemory,
  service,
  provisionService,
  stopGateway,
} from './platform.js'
const meta = dir + '/install.json'
const adding = dir + '/adding.json'
const registration = dir + '/codex.json'
const stagedHook = dir + '/adding-register.js'
const hook = '/plugin/hooks/register.js'
const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
export const finalRemoval = profileDir + '/.openmodelbridge-removing.json'
const root = fileURLToPath(new URL('../', import.meta.url))
export async function ask(prompt: string) {
  if (!stdin.isTTY || !stdout.isTTY) throw Error('Use an independent interactive terminal.')
  const term = createInterface({ input: stdin, output: stdout })
  try {
    return (await term.question(prompt)).trim()
  } finally {
    term.close()
  }
}

const labels = { claude: 'Claude Code', codex: 'Codex CLI' }
type Client = keyof typeof labels
type Assistant = { client: Client, original: string, file?: string, binary?: string, installed: boolean }

function detect(client: Client, first: boolean): Assistant {
  const saved = first ? undefined : client === 'codex'
    ? existsSync(registration) && json(registration).binary
    : json(meta).original
  const { original, file } = originalCLI(saved || undefined, client, !first && !saved)
  const binary = client === 'codex' ? codexBinary(original) : undefined
  if (client === 'claude') checkVersion(original)
  return { client, original, file, binary, installed: Boolean(saved) }
}

async function choose(options: Assistant[]) {
  if (options.length < 2) return options
  const selected = new Set(options)
  let cursor = 0
  console.log('Which coding assistants would you like to configure?')
  const draw = () => {
    for (const [i, option] of options.entries())
      console.log((cursor === i ? '> ' : '  ') + (selected.has(option) ? '[x] ' : '[ ] ') +
        labels[option.client] + (option.installed ? ' (already configured)' : ''))
    stdout.write('↑/↓ move · Space toggle · Enter confirm · Esc cancel')
  }
  const raw = stdin.isRaw
  emitKeypressEvents(stdin)
  stdin.setRawMode(true)
  try {
    return await new Promise<Assistant[]>(resolve => {
      function press(_: string, key: Key) {
        const confirm = key.name === 'return' || key.name === 'enter'
        if (confirm || key.name === 'escape' || key.ctrl) {
          stdin.off('keypress', press)
          resolve(confirm ? options.filter(o => selected.has(o)) : [])
          return
        }
        if (key.name === 'up' || key.name === 'down') cursor = 1 - cursor
        else if (key.name === 'space') {
          const option = options[cursor]
          if (selected.has(option)) selected.delete(option)
          else selected.add(option)
        } else return
        stdout.moveCursor(0, -2)
        stdout.cursorTo(0)
        draw()
      }
      stdin.on('keypress', press)
      stdin.resume()
      draw()
    })
  } finally {
    stdin.pause()
    stdin.setRawMode(raw)
    console.log()
  }
}

export async function setup(request?: Client) {
  if (request === 'codex' && !accountBuild) throw Error('Activation blocked. Use the Linux account package.')
  if (!stdin.isTTY || !stdout.isTTY) throw Error('Use an independent interactive terminal.')
  checkPairShell()
  const create = !existsSync(profileDir) && !existsSync(meta)
  checkPlatform()
  selectProfile(create)
  const end = lockFile('retire')
  try {
    if (existsSync(removing) || existsSync(finalRemoval))
      throw Error('Removal pending. Run uninstall to finish.')
    await configure(request)
  } finally {
    end()
  }
}

// The caller holds retire and exclusive sessions locks. Only replay owned
// writes, including the case where the last rename already succeeded.
export function recoverAddition() {
  if (!existsSync(adding)) return
  const { client, original, before, bound, own, file } = json(adding)
  const m = json(meta)
  const conflict = Error('Configuration changed. Check the pending installation.')
  if (!isAbsolute(original)) throw conflict
  if (client === 'codex') {
    if (!m.original) throw conflict
    if (existsSync(registration)) {
      if (!same(json(registration), { binary: original })) throw conflict
    } else write(registration, { binary: original })
  } else if (client === 'claude') {
    const current = existsSync(settings) ? json(settings) : {}
    if (!existsSync(registration) || (m.original && m.original !== original) ||
        (!same(current, {}) && !same(current, own))) throw conflict
    const active = dir + '/dist' + hook
    if (existsSync(stagedHook)) {
      if (digest(active) !== before || digest(stagedHook) !== bound) throw conflict
      renameSync(stagedHook, active)
    } else if (digest(active) !== bound) throw conflict
    if (!same(current, own)) write(settings, own)
    write(meta, { ...m, original, installed: own, statusConsent: true, line: true })
  } else throw conflict
  linkClient(client, false, file)
  checkLauncher(true)
  rmSync(adding)
  if (file) console.log('Added OpenModelBridge to PATH in ' + file + '. Open a new terminal.')
  return client as Client
}

async function configure(request?: Client) {
  const firstInstall = !existsSync(meta)
  const version = json(root + 'package.json').version
  if (!firstInstall && installation().version !== version)
    throw Error('Existing installation differs. Use omb update for stable releases. For another preview, uninstall with the installed version first.')
  let recovered: Client | undefined
  if (!firstInstall && existsSync(adding)) {
    const release = lockFile('sessions')
    try { recovered = recoverAddition() } finally { release() }
  }
  const clients: Client[] = request ? [request] : accountBuild ? ['claude', 'codex'] : ['claude']
  const options: Assistant[] = []
  const unlock = firstInstall ? undefined : lockFile('sessions', true)
  let selected: Assistant[]
  try {
    if (!firstInstall) checkLauncher()
    for (const client of clients) {
      try { options.push(detect(client, firstInstall)) }
      catch (error) {
        if (clients.length === 1) throw error
        const reason = error instanceof Error && /^(Activation blocked|Unsupported |Existing )/.test(error.message)
          ? error.message.split('\n')[0] : 'Could not verify the original executable and version.'
        console.log(labels[client] + ' unavailable. ' + reason)
      }
    }
    if (!options.length) throw Error('Use a supported version of Claude Code or Codex CLI.')
    selected = await choose(options)
  } finally { unlock?.() }
  if (!selected.length) return console.log('Setup cancelled.')
  const pending = selected.filter(o => !o.installed)
  if (firstInstall) {
    // Both launchers use the same PATH directory. Preserve any native
    // executable already occupying ~/.local/bin.
    const file = selected.find(o => o.file)?.file
    await installFirst(pending.shift()!, version, file)
  }
  for (const option of pending) {
    const { client, original, binary } = option
    const file = firstInstall ? undefined : option.file
    const release = lockFile('sessions')
    try {
      checkLauncher()
      if (installation().version !== version || !existsSync(dir + '/dist/codex-launch.js'))
        throw Error('Existing installation differs. Retry with the installed version.')
      linkClient(client, true, file)
      if (client === 'codex') {
        write(adding, { client, original: binary, file })
      } else {
        const before = existsSync(settings) ? json(settings) : {}
        if (!same(before, {})) throw Error('Existing Claude settings require review.')
        const own = { ...profile(before), statusLine: statusCommand }
        // Validate and bind a copy. A failed validation must leave the
        // fingerprinted plugin in the installed runtime untouched.
        const stage = mkdtempSync(dir + '/.adding-')
        try {
          cpSync(dir + '/dist/plugin', stage + '/plugin', { recursive: true })
          cpSync(dir + '/dist/package.json', stage + '/package.json')
          preparePlugin(stage, original)
          renameSync(stage + hook, stagedHook)
          write(adding, { client, original, file, own, before: digest(dir + '/dist' + hook), bound: digest(stagedHook) })
        } finally { rmSync(stage, { recursive: true, force: true }) }
      }
      recoverAddition()
    } finally { release() }
  }
  const state = await ensure()
  if (state.Frozen) throw Error('Removal pending. Run uninstall to continue or cancel.')
  checkLauncher()
  const claude = selected.find(o => o.client === 'claude')
  const codex = selected.some(o => o.client === 'codex')
  if (recovered === 'claude' || (claude && (!claude.installed || !accountBuild))) {
    await control('catalog')
    await syncPicker()
  }
  if (claude) console.log('Anthropic · Native subscription managed by Claude Code' + (privatePair ? '' : ' (simulated)'))
  if (codex) console.log('Codex manages ChatGPT sign-in. Use codex login in a separate terminal.')
  if (firstInstall || !accountBuild) await providerMenu(state)
  else console.log('Provider connections are shared. Run omb to manage them.')
  for (const option of selected) {
    if (option.installed) console.log(labels[option.client] + ' is already configured.')
  }
  if (claude) {
    console.log('Ready. Open claude and use /model.')
    if (privatePair) console.log('Use the official Claude sign-in in this separate profile if prompted.')
  }
  if (codex) {
    console.log('Ready. Open codex in a project directory and use /model.')
    console.log('With external models connected, use !omb providers and !omb status inside Codex.')
  }
}

async function installFirst({ client, original, binary }: Assistant, version: string, file?: string) {
  const codex = client === 'codex'
  const before = !codex && existsSync(settings) ? json(settings) : {}
  const own = profile(before)
  if (
    existsSync(dir) ||
    existsSync(service) ||
    (privatePair &&
      ['env', 'apiKeyHelper', 'forceLoginMethod', 'model', 'modelOverrides'].some(
        (k) => k in before,
      )) ||
    before.sandbox ||
    before.hooks ||
    before.modelPicker?.replace ||
    Object.keys(own.env).some((k) => k in (before.env ?? {}))
  )
    throw Error('Existing configuration conflicts with setup.')
  const statusConsent =
    !before.statusLine || (await ask('Replace your current status line? [y/N] ')) === 'y'
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let pid = 0
  let launched = false
  let serviceCreated = false
  try {
    cpSync(root + 'dist', dir + '/dist', { recursive: true })
    if (accountBuild) symlinkSync('dist/package.json', dir + '/package.json')
    else write(dir + '/package.json', { type: 'module', version, protocol })
    for (const name of ['client', 'service', 'control'])
      run(
        'openssl',
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-days',
        '365',
        '-subj',
        '/CN=' + name,
        '-addext',
        'subjectAltName=IP:127.0.0.1',
        '-keyout',
        dir + '/' + name + '.key',
        '-out',
        dir + '/' + name + '.crt',
      )
    write(dir + '/state.json', { Sessions: {} })
    cpSync(root + 'plugin', dir + '/dist/plugin', { recursive: true })
    if (!codex) preparePlugin(dir + '/dist', original)
    const installed = merge(before, own)
    serviceCreated = provisionService()
    write(meta, {
      original: codex ? undefined : original,
      before: {
        model: before.model,
        permissions: before.permissions,
        modelPicker: before.modelPicker,
        statusLine: before.statusLine,
        env: before.env ? {} : undefined,
      },
      installed: codex ? {} : { ...own, modelPicker: before.modelPicker, statusLine: before.statusLine },
      statusConsent: !codex && statusConsent,
      service: serviceCreated,
    })
    if (codex) write(registration, { binary })
    pid = (await ensure()).PID
    if (!codex) {
      write(settings, installed)
      if (statusConsent) await line(true)
    }
    installLauncher(file, client)
    launched = true
    if (!codex) checkVersion(launcherPath())
    if (file) console.log('Added OpenModelBridge to PATH in ' + file + '. Open a new terminal before using ' + client + '.')
  } catch (e) {
    if (launched) removeLauncher()
    if (pid || serviceCreated) stopGateway(serviceCreated, pid)
    if (existsSync(service)) rmSync(service)
    if (!codex && existsSync(settings)) write(settings, before)
    rmSync(dir, { recursive: true })
    throw e
  }
}

// The dedicated two-provider validation build keeps its original scope.
export const slots = privatePair && !accountBuild && !codexGuest ? [1] : accountBuild ? externalSlots : externalSlots.slice(0, 4)

export async function providerMenu(state: Snapshot) {
  if (state.Frozen) throw Error('Removal pending. Run uninstall to continue or cancel.')
  if (!privatePair) console.log('Offline laboratory only. Use synthetic credentials.')
  console.log('\nOpenModelBridge · Providers')
  const entries = providerEntries(state, slots)
  for (const { slot, name } of entries) {
    const status = providerStatus(state, slot)
    console.log((slot < codes.length ? slot : slot + 1) + '. ' + name + ' · ' + status)
  }
  if (accountBuild) console.log(codes.length + '. Custom Provider · Add an OpenAI-compatible endpoint')
  console.log('Switching providers may share previous context and incur charges.')
  for (;;) {
    const answer = await ask('Provider number or name (Enter to exit): ')
    if (!answer) return
    const add = accountBuild && [String(codes.length), 'custom', 'custom provider'].includes(answer.trim().toLowerCase())
    const Slot = add ? 0 : providerSlot(answer, slots, state)
    if (Slot === undefined) {
      console.log(codexGuest ? 'Choose a listed external provider.' :
        'Choose a listed external provider. Claude Code manages Anthropic sign-in.')
      continue
    }
    if (Slot === 0 || Slot >= 5) return configureProvider(state, Slot)
    if (Slot === 1) console.log('CheaperInference may route internally for the same model.')
    if (Slot === 2) console.log('Provider API access required. The public catalog cannot verify your key.')
    if (Slot === 3) console.log('RouterPlus may route your request through its upstream providers.')
    if (Slot === 4) console.log('Nexus Auto lets Fireworks choose a model each turn, including via account-level Provider Keys.')
    checkCredentialMemory()
    const storage = accountBuild ? await control<string>('storage', { Slot }) : 'memory'
    if (storage !== 'keyring' && (storage !== 'memory' || state.Providers[Slot].Keyring)) {
      console.error('Unlock the default Linux keyring and check secret-tool and busctl, then retry omb.')
      throw Error()
    }
    const Keyring = storage === 'keyring'
    console.log(Keyring
      ? 'Saved keys use Linux Secret Service and survive gateway restarts.'
      : 'Memory only. Enter credentials again after every gateway restart.')
    if (state.Available[Slot])
      console.log('Enter a replacement key or press Enter to keep the current key.')
    // Only the protected helper reads the terminal and sends the key.
    stdin.pause()
    const result = spawnSync(dir + '/dist/gateway', [dir, Keyring ? '--store' : '--connect', String(Slot)],
      { stdio: 'inherit' })
    if (result.status === 2) return
    if (result.status !== 0) throw Error(Keyring
      ? 'Request refused. Key storage is unconfirmed. Retry with omb or disconnect the provider to clear its key.'
      : 'Request refused by the gateway.')
    const connected = await control('status')
    if (!codexGuest) await syncPicker()
    const count = connected.Providers[Slot].Models?.length ?? 0
    console.log(
      names[Slot] + ' ' + readyLabel(Slot).toLowerCase() + ' · ' + count + (count === 1 ? ' model' : ' models') + ' in /model.',
    )
    return
  }
}

const international = { '': 'International', china: 'China' }
const regions: Record<string, Record<string, string>> = {
  zai: international, kimi: international, mm: international, ali: international,
  mimo: { singapore: 'Singapore', china: 'China', europe: 'Europe' },
  step: { '': 'International Step Plan', api: 'International API', china: 'China Step Plan', 'china-api': 'China API' },
}

async function chooseModels(data: Snapshot, Slot: number) {
  const p = data.Providers[Slot]
  if (!p.Confirm) return
  const catalog = p.Catalog ?? []
  console.log('Select models enabled for your account that support streaming and tool calling.')
  if (p.Selected?.length) console.log('Current selection: ' + p.Selected.join(', '))
  const manual = p.Manual && codes[Slot] !== 'step'
  if (!manual) {
    if (!catalog.length) { console.log('No eligible models returned.'); return }
    for (const [i, id] of catalog.entries()) console.log((i + 1) + '. ' + id)
  }
  const answer = await ask(manual
    ? 'Model IDs from your provider console, separated by commas (Enter to keep): '
    : 'Model numbers separated by commas, or all (Enter to keep): ')
  if (!answer) return
  const choices = answer.split(',').map(s => s.trim())
  const Selected = manual ? choices : answer === 'all' ? catalog : choices.map(s => catalog[Number(s) - 1])
  if (Selected.some(id => !id || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,180}$/.test(id))) throw Error()
  await control('select', { Slot, Code: p.Code, Selected: [...new Set(Selected)] })
}

async function configureProvider(state: Snapshot, Slot: number) {
  const current = state.Providers[Slot]
  const custom = Slot === 0 || Slot >= codes.length
  const Code = current.Code ?? codes[Slot]
  const cfg: Settings = { Code: Slot ? Code : '', Variant: current.Variant ?? '' }
  const connected = Slot && (state.Available[Slot] || current.Keyring || current.Disabled || current.Models)
  if (connected) {
    const action = await ask('Enter to rotate the key' + (current.Confirm ? ', m to edit models' : '') +
      (custom ? ', n to rename, u to change Base URL' : regions[codes[Slot]] ? ', r to change region or access' : '') +
      ', x to cancel: ')
    if (action === 'x') return
    if (action === 'm' && current.Confirm) {
      await chooseModels(state, Slot)
      await syncPicker()
      return
    }
    if (action === 'n' && custom) {
      const Name = await ask('New provider name: ')
      if (Name) await control('rename', { Slot, Code, Name })
      await syncPicker()
      return
    }
    if (action && !(custom && action === 'u') && !(regions[codes[Slot]] && action === 'r')) throw Error()
    if (custom && !action) Object.assign(cfg, { Base: current.Base, Name: current.Name, Manual: !!current.Manual })
    if (!custom && !action) cfg.Variant = current.Variant ?? ''
    if (action === 'r' || codes[Slot] === 'mimo' && !current.Variant) cfg.Variant = undefined
  }
  if (custom && !cfg.Base) {
    cfg.Name = current.Name ?? await ask('Provider name: ')
    if (!cfg.Name) return
    cfg.Base = (await ask('OpenAI-compatible Base URL: ')).replace(/\/+$/, '')
    if (!cfg.Base) return
    cfg.Manual = (await ask('Enter to discover models, or m for manual model IDs: ')) === 'm'
  }
  if (regions[codes[Slot]] && (!connected || cfg.Variant === undefined)) {
    const choices = Object.values(regions[codes[Slot]])
    const variants = Object.keys(regions[codes[Slot]])
    const previous = Math.max(1, variants.indexOf(current.Variant ?? '') + 1)
    const value = await ask(choices.map((name, i) => (i + 1) + '. ' + name).join(' · ') + ' (Enter for ' + previous + '): ')
    const index = Number(value || previous) - 1
    if (!choices[index]) throw Error()
    cfg.Variant = variants[index]
  }
  if (custom) {
    cfg.NoKey = (await ask('Use without an API key? [y/N] ')) === 'y'
    if (cfg.NoKey && await ask('Send conversation content to ' + cfg.Base + ' without authentication? [yes/no] ') !== 'yes') return
  }
  if (codes[Slot] === 'or') console.log('OpenRouter uses your account routing preferences, including internal fallback.')
  if (codes[Slot] === 'ali') console.log('Coding Plan is for interactive coding tools only. Use a dedicated plan key.')
  if (codes[Slot] === 'omp') console.log('Use your personal Stencil API key. Only externally authorized models are available.')
  let connectedCode: string | undefined
  if (cfg.NoKey) {
    connectedCode = (await control('connect', { Slot, ...cfg })).Connected
  } else {
    checkCredentialMemory()
    const storage = await control<string>('storage', { Slot })
    if (!['memory', 'keyring'].includes(storage)) throw Error()
    cfg.Keyring = storage === 'keyring'
    console.log(cfg.Keyring ? 'Saved keys use Linux Secret Service.' : 'Memory only. Reconnect after a gateway restart.')
    stdin.pause()
    const result = spawnSync(dir + '/dist/gateway', [dir, '--configure', String(Slot)],
      { stdio: ['pipe', 'pipe', 'inherit'], input: JSON.stringify(cfg), encoding: 'utf8' })
    if (result.status === 2) return
    if (result.status !== 0) throw Error()
    connectedCode = result.stdout
  }
  const data = await control('status')
  const index = providerEntries(data).find(x => x.code === connectedCode)?.slot
  if (!index || Slot && index !== Slot) throw Error()
  await chooseModels(data, index)
  await syncPicker()
  const fresh = await control('status')
  const entry = providerEntries(fresh).find(x => x.slot === index && x.code === connectedCode)
  if (!entry) throw Error()
  console.log(entry.name + ' · ' + (fresh.Providers[index].Models?.length ?? 0) + ' models in /model.')
}

function restoredProfile(m: Settings, current: Settings) {
  // The native picker may replace the validation profile's initial model.
  if (privatePair && current.model !== m.installed.model) delete m.installed.model
  const restored = restore(current, m.before, m.installed)
  if (restored.model?.startsWith('omb/')) {
    if (m.before.model) restored.model = m.before.model
    else delete restored.model
  }
  return restored
}

// Commit only after consent, history verification and purge. Store a digest
// instead of copying potentially sensitive user settings into the checkpoint.
export async function finish() {
  const resuming = existsSync(removing)
  const digest = (value: Settings) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  if (!resuming || !json(removing).clean) {
    const m = json(meta)
    const current = m.original ? json(settings) : {}
    if (!resuming) {
      checkLauncher()
      const restored = m.original ? restoredProfile(m, current) : {}
      await control('purge')
      write(removing, { restored: digest(restored) })
    }
    const expected = json(removing).restored
    if (digest(current) !== expected) {
      const restored = restoredProfile(m, current)
      if (digest(restored) !== expected) throw Error('Configuration changed. Removal paused.')
      write(settings, restored)
    }
    removeLauncher(resuming)
    const state = await ensure()
    if (!state.Frozen) throw Error('Removal pending. Gateway is not frozen.')
    stopGateway(m.service, state.PID)
    write(removing, { clean: true })
  }
  for (const name of readdirSync(dir)) {
    if (name !== 'removing.json' && name !== 'sessions.lock')
      rmSync(dir + '/' + name, { recursive: true, force: true })
  }
  // Keep the checkpoint reachable until the last lock and directory are gone.
  renameSync(removing, finalRemoval)
  finishDirectory()
}

export function finishDirectory() {
  if (json(finalRemoval).clean !== true) throw Error('Removal pending. Invalid checkpoint.')
  if (existsSync(dir)) {
    rmSync(dir + '/sessions.lock', { force: true })
    rmdirSync(dir)
  }
  rmSync(finalRemoval)
  console.log('OpenModelBridge removed.')
}
