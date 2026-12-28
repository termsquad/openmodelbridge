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
import { stdin, stdout } from 'node:process'
import { createHash } from 'node:crypto'
import { line, syncPicker, removing, statusCommand } from './preferences.js'
import {
  names,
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
export async function setup(codex = false) {
  if (codex && !accountBuild) throw Error('Activation blocked. Use the Linux account package.')
  if (!stdin.isTTY || !stdout.isTTY) throw Error('Use an independent interactive terminal.')
  checkPairShell()
  // Refuse conflicting launchers before creating a new profile.
  const create = !existsSync(profileDir) && !existsSync(meta)
  if (create) {
    originalCLI(undefined, codex ? 'codex' : 'claude')
  }
  checkPlatform()
  selectProfile(create)
  const end = lockFile('retire')
  try {
    if (existsSync(removing) || existsSync(finalRemoval))
      throw Error('Removal pending. Run uninstall to finish.')
    await configure(codex)
  } finally {
    end()
  }
}

// The caller holds retire and exclusive sessions locks. Only replay owned
// writes, including the case where the last rename already succeeded.
export function recoverAddition() {
  if (!existsSync(adding)) return
  const { client, original, before, bound, own } = json(adding)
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
  linkClient(client)
  checkLauncher(true)
  rmSync(adding)
}

async function configure(codex: boolean) {
  const firstInstall = !existsSync(meta)
  const version = json(root + 'package.json').version
  if (!firstInstall && installation().version !== version)
    throw Error('Existing installation differs. Use omb update for stable releases. For another preview, uninstall with the installed version first.')
  if (!firstInstall && existsSync(adding)) {
    const release = lockFile('sessions')
    try { recoverAddition() } finally { release() }
  }
  const client = codex ? 'codex' : 'claude'
  const installed = firstInstall ? undefined : codex
    ? existsSync(registration) && json(registration).binary
    : json(meta).original
  const { original, file } = originalCLI(installed || undefined, client, !firstInstall && !installed)
  const binary = codex ? codexBinary(original) : undefined
  if (!codex) checkVersion(original)
  if (!firstInstall && !installed) {
    const release = lockFile('sessions')
    try {
      checkLauncher()
      if (installation().version !== version || !existsSync(dir + '/dist/codex-launch.js'))
        throw Error('Existing installation differs. Retry with the installed version.')
      linkClient(client, true)
      if (codex) {
        write(adding, { client, original: binary })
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
          write(adding, { client, original, own, before: digest(dir + '/dist' + hook), bound: digest(stagedHook) })
        } finally { rmSync(stage, { recursive: true, force: true }) }
      }
      recoverAddition()
    } finally { release() }
  }
  if (firstInstall) {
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
  const state = await ensure()
  if (state.Frozen) throw Error('Removal pending. Run uninstall to continue or cancel.')
  const m = json(meta)
  if (codex) {
    checkLauncher()
    console.log('Codex manages ChatGPT sign-in. Use codex login in a separate terminal.')
    await providerMenu(state)
    console.log('Ready. Open codex in a project directory and use /model.')
    console.log('With external models connected, use !omb providers and !omb status inside Codex.')
    return
  }
  if (
    !firstInstall &&
    !m.statusConsent &&
    (await ask('Replace your current status line? [y/N] ')) === 'y'
  ) {
    await line(true, true)
  }
  await control('catalog')
  await syncPicker()
  console.log(
    'Anthropic · Native subscription managed by Claude Code' + (privatePair ? '' : ' (simulated)'),
  )
  await providerMenu(state)
  console.log('Ready. Open claude and use /model.')
  if (privatePair) console.log('Use the official Claude sign-in in this separate profile if prompted.')
}

// The dedicated two-provider validation build keeps its original scope.
export const slots = privatePair && !accountBuild && !codexGuest ? [1] : externalSlots

export async function providerMenu(state: Snapshot) {
  if (state.Frozen) throw Error('Removal pending. Run uninstall to continue or cancel.')
  if (!privatePair) console.log('Offline laboratory only. Use synthetic credentials.')
  console.log('\nOpenModelBridge · Providers')
  for (const i of slots) {
    const status = providerStatus(state, i)
    console.log(i + '. ' + names[i] + ' · ' + status)
  }
  console.log('Switching providers may share previous context and incur charges.')
  for (;;) {
    const answer = await ask('Provider number or name (Enter to exit): ')
    if (!answer) return
    const Slot = providerSlot(answer, slots)
    if (!Slot) {
      console.log(codexGuest ? 'Choose a listed external provider.' :
        'Choose a listed external provider. Claude Code manages Anthropic sign-in.')
      continue
    }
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
