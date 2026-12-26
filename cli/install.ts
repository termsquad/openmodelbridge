import {
  readSync,
  symlinkSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { fileURLToPath } from 'node:url'
import { preparePlugin } from './plugin.js'
import { checkVersion, installation, protocol } from './compatibility.js'
import { accountBuild } from './target.js'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { isDeepStrictEqual as same } from 'node:util'
import {
  names,
  providerSlot,
  externalSlots,
  readyLabel,
  merge,
  restore,
  rows,
  type Settings,
  type Snapshot,
} from './config.js'
import { cli, control, dir, ensure, json, node, run, settings, write } from './runtime.js'

import {
  checkPairShell,
  privatePair,
  selectProfile,
  profile,
  originalCLI,
  launcherPath,
  installLauncher,
  removeLauncher,
  checkLauncher,
  checkPlatform,
  useKeyring,
  service,
  provisionService,
  stopGateway,
} from './platform.js'
const meta = dir + '/install.json'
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
function secret() {
  if (!stdin.isTTY || !stdout.isTTY) throw Error('Interactive terminal required.')
  stdin.pause()
  stdin.setRawMode(true)
  stdout.write('API key (hidden): ')
  try {
    let value = ''
    const buf = Buffer.alloc(1)
    const pause = new Int32Array(new SharedArrayBuffer(4))
    for (;;) {
      try {
        if (readSync(0, buf, 0, 1, null) !== 1) break
      } catch (e: any) {
        if (e.code !== 'EAGAIN') throw e
        Atomics.wait(pause, 0, 0, 20)
        continue
      }
      const ch = buf.toString()
      buf.fill(0)
      if (ch === '\r' || ch === '\n') return value
      if (ch === '\u0003' || ch === '\u0004') throw Error('Cancelled.')
      if (ch === '\u007f') {
        value = value.slice(0, -1)
        continue
      }
      if (!/^[!-~]$/.test(ch) || value.length >= 4096) throw Error('Invalid input.')
      value += ch
    }
    throw Error('Input closed.')
  } finally {
    stdin.setRawMode(false)
    stdin.pause()
    stdout.write('\n')
  }
}

export function syncPicker(data: Snapshot) {
  const m = json(meta),
    current = json(settings)
  if (!same(current.modelPicker, m.installed.modelPicker))
    throw Error('Picker changed. Resolve conflicts first.')
  const previous = m.before.modelPicker ?? {}
  const options = [...(previous.options ?? []), ...rows(data)]
  const modelPicker = { ...previous, options }
  if (!same(current.modelPicker, modelPicker)) {
    write(settings, { ...current, modelPicker })
    write(meta, { ...m, installed: { ...m.installed, modelPicker } })
  }
}
export function line(enabled: boolean) {
  const m = json(meta),
    current = json(settings)
  if (!same(current.statusLine, m.installed.statusLine)) throw Error('Status line changed.')
  if (enabled && !m.statusConsent) throw Error('Run setup to approve replacing your status line.')
  const statusLine = enabled
    ? { type: 'command', command: node + ' ' + cli + ' render' }
    : m.before.statusLine
  write(settings, { ...current, statusLine })
  write(meta, { ...m, installed: { ...m.installed, statusLine }, line: enabled })
}

export async function setup() {
  if (!stdin.isTTY || !stdout.isTTY) throw Error('Use an independent interactive terminal.')
  checkPairShell()
  const firstInstall = !existsSync(meta)
  const version = json(root + 'package.json').version
  if (!firstInstall && installation().version !== version)
    throw Error('Existing installation differs. Use omb update to check for updates.')
  const { original, file } = originalCLI(firstInstall ? undefined : json(meta).original)
  checkPlatform()
  selectProfile(firstInstall)
  checkVersion(original)
  if (firstInstall) {
    const before = existsSync(settings) ? json(settings) : {}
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
      preparePlugin(dir + '/dist', original)
      const installed = merge(before, own)
      serviceCreated = provisionService()
      write(meta, {
        original,
        before: {
          model: before.model,
          permissions: before.permissions,
          modelPicker: before.modelPicker,
          statusLine: before.statusLine,
          env: before.env ? {} : undefined,
        },
        installed: { ...own, modelPicker: before.modelPicker, statusLine: before.statusLine },
        statusConsent,
        service: serviceCreated,
      })
      pid = (await ensure()).PID
      write(settings, installed)
      if (statusConsent) line(true)
      installLauncher(file)
      launched = true
      checkVersion(launcherPath())
      if (file) console.log('Added OpenModelBridge to PATH in ' + file + '. Open a new terminal before using claude.')
    } catch (e) {
      if (launched) removeLauncher()
      if (pid || serviceCreated) stopGateway(serviceCreated, pid)
      if (existsSync(service)) rmSync(service)
      if (existsSync(settings)) write(settings, before)
      rmSync(dir, { recursive: true })
      throw e
    }
  }
  const state = await ensure()
  if (state.Frozen) throw Error('Removal pending. Run uninstall to continue or cancel.')
  const m = json(meta)
  if (
    !firstInstall &&
    !m.statusConsent &&
    (await ask('Replace your current status line? [y/N] ')) === 'y'
  ) {
    write(meta, { ...m, statusConsent: true })
    line(true)
  }
  syncPicker(await control('catalog'))
  console.log(
    'Anthropic · Native subscription managed by Claude Code' + (privatePair ? '' : ' (simulated)'),
  )
  await providerMenu(state)
  console.log('Ready. Open claude and use /model.')
  if (privatePair) console.log('Use the official Claude sign-in in this separate profile if prompted.')
}

// The dedicated two-provider validation build keeps its original scope.
export const slots = privatePair && !accountBuild ? [1] : externalSlots

export async function providerMenu(state: Snapshot) {
  if (state.Frozen) throw Error('Removal pending. Run uninstall to continue or cancel.')
  if (!privatePair) console.log('Offline laboratory only. Use synthetic credentials.')
  console.log('\nOpenModelBridge · Providers')
  for (const i of slots) {
    const status = state.Providers[i].Disabled
      ? 'Disabled'
      : state.Available[i]
        ? readyLabel(i)
        : 'Not connected'
    console.log(i + '. ' + names[i] + ' · ' + status)
  }
  console.log('Switching providers may share previous context and incur charges.')
  for (;;) {
    const answer = await ask('Provider number or name (Enter to exit): ')
    if (!answer) return
    const Slot = providerSlot(answer, slots)
    if (!Slot) {
      console.log('Choose a listed external provider. Claude Code manages Anthropic sign-in.')
      continue
    }
    if (Slot === 1) console.log('CheaperInference may route internally for the same model.')
    if (Slot === 2) console.log('Provider API access required. The public catalog cannot verify your key.')
    if (Slot === 3) console.log('RouterPlus may route your request through its upstream providers.')
    if (Slot === 4) console.log('Nexus Auto lets Fireworks choose a model each turn, including via account-level Provider Keys.')
    const Keyring = useKeyring()
    if (state.Available[Slot])
      console.log('Enter a replacement key or press Enter to keep the current key.')
    const Key = secret()
    if (!Key) return
    const connected = await control('connect', { Slot, Key, Keyring })
    syncPicker(connected)
    const count = connected.Providers[Slot].Models?.length ?? 0
    console.log(
      names[Slot] + ' ' + readyLabel(Slot).toLowerCase() + ' · ' + count + (count === 1 ? ' model' : ' models') + ' in /model.',
    )
    return
  }
}

export async function finish(data: Snapshot) {
  const m = json(meta),
    current = json(settings)
  checkLauncher()
  // The native picker may replace the validation profile's initial model.
  if (privatePair && current.model !== m.installed.model) delete m.installed.model
  const restored = restore(current, m.before, m.installed)
  if (restored.model?.startsWith('omb/')) {
    if (m.before.model) restored.model = m.before.model
    else delete restored.model
  }
  await control('purge')
  stopGateway(m.service, data.PID)
  write(settings, restored)
  removeLauncher()
  rmSync(dir, { recursive: true })
}
