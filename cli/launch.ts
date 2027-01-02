#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { guard, checkPairShell, dir, execLocked, launchCommand, selectProfile, node } from './platform.js'
import { preferences } from './preferences.js'
import { json } from './runtime.js'
import { claudeMode, launchArgs } from './launcher.js'
import { checkVersion } from './compatibility.js'

// Imports by the updater and the locked preflight must not start another launcher.
if (process.argv[1]) await main()

export async function main(args?: string[]) {
  try {
    guard()
    if (!args) return execLocked(process.argv.slice(2))
    checkPairShell()
    const enabled = claudeMode() === 'on'
    if (enabled) selectProfile()
    else if (process.env.CLAUDE_CONFIG_DIR) throw Error()
    const meta = await preferences(() => json(dir + '/install.json'))
    checkVersion(meta.original)
    const info = args.length === 1 && ['--version', '-v', '--help', '-h'].includes(args[0])
    let models: string[] | null = null
    if (enabled) {
      if (existsSync(dir + '/transport-migration.json') || existsSync(dir + '/client.key')) throw Error()
      const plugin = dir + '/dist/plugin'
      for (const path of ['/.claude-plugin/plugin.json', '/hooks/hooks.json', '/hooks/register.js'])
        if (!existsSync(plugin + path)) throw Error()
      models = (meta.installed.modelPicker?.options ?? [])
        .map((o: any) => o.model)
        .filter((m: unknown) => typeof m === 'string' && m.startsWith('omb/'))
      if (!info) args.unshift('--plugin-dir', plugin)
    }
    const command = info ? args : launchArgs(args, models, process.env)
    if (enabled && !info && args[2] !== 'auth') {
      launchCommand(node, [dir + '/dist/claude-transport.js', 'outside', meta.original, ...command])
    } else launchCommand(meta.original, command)
  } catch (error) {
    console.error(
      error instanceof Error && error.message.startsWith('Unsupported Claude Code.')
        ? error.message
        : 'OpenModelBridge blocked launch. Check the original CLI, settings and routing options.',
    )
    process.exitCode = 1
  }
}
