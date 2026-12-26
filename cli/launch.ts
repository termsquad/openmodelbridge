#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { guard, checkPairShell, dir, execOriginal, selectProfile } from './platform.js'
import { preferences } from './preferences.js'
import { json } from './runtime.js'
import { claudeMode, launchArgs } from './launcher.js'
import { checkVersion, versionError } from './compatibility.js'

// The updater imports this entry point without invoking the CLI.
if (process.argv[1]) await main()

async function main() {
  try {
    guard()
    checkPairShell()
    const enabled = claudeMode() === 'on'
    if (enabled) selectProfile()
    else if (process.env.CLAUDE_CONFIG_DIR) throw Error()
    const meta = await preferences(() => json(dir + '/install.json'))
    checkVersion(meta.original)
    const args = process.argv.slice(2)
    const info = args.length === 1 && ['--version', '-v', '--help', '-h'].includes(args[0])
    let models: string[] | null = null
    if (enabled) {
      const plugin = dir + '/dist/plugin'
      for (const path of ['/.claude-plugin/plugin.json', '/hooks/hooks.json', '/hooks/register.js'])
        if (!existsSync(plugin + path)) throw Error()
      models = (meta.installed.modelPicker?.options ?? [])
        .map((o: any) => o.model)
        .filter((m: unknown) => typeof m === 'string' && m.startsWith('omb/'))
      if (!info) args.unshift('--plugin-dir', plugin)
    }
    execOriginal(
      meta.original,
      info ? args : launchArgs(args, models, process.env),
    )
  } catch (error) {
    console.error(
      error instanceof Error && error.message === versionError
        ? versionError
        : 'OpenModelBridge blocked launch. Check the original CLI, settings and routing options.',
    )
    process.exitCode = 1
  }
}
