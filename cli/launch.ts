#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { guard, checkPairShell, dir, execOriginal, selectProfile } from './platform.js'
import { json } from './runtime.js'
import { launchArgs } from './launcher.js'
import { checkVersion, versionError } from './compatibility.js'

try {
  guard()
  checkPairShell()
  selectProfile()
  const meta = json(dir + '/install.json')
  checkVersion(meta.original)
  const models = (meta.installed.modelPicker?.options ?? [])
    .map((o: any) => o.model)
    .filter((m: unknown) => typeof m === 'string' && m.startsWith('omb/'))
  const args = process.argv.slice(2)
  const plugin = dir + '/dist/plugin'
  for (const path of ['/.claude-plugin/plugin.json', '/hooks/hooks.json', '/hooks/register.js'])
    if (!existsSync(plugin + path)) throw Error()
  execOriginal(
    meta.original,
    args.length === 1 && ['--version', '-v', '--help', '-h'].includes(args[0])
      ? args
      : launchArgs(['--plugin-dir', plugin, ...args], models, process.env),
  )
} catch (error) {
  console.error(
    error instanceof Error && error.message === versionError
      ? versionError
      : 'OpenModelBridge blocked launch. Check the original CLI, settings and routing options.',
  )
  process.exitCode = 1
}
