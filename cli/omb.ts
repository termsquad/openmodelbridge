#!/usr/bin/env node
import { checkLauncher, checkPairShell, guard, selectProfile } from './platform.js'
import { ensure } from './runtime.js'
import { providerMenu } from './install.js'
import { update } from './update.js'
import { installation, versionError } from './compatibility.js'
import { setClaudeMode } from './launcher.js'

const [, , command, mode] = process.argv
const toggle = command === 'claude' && process.argv.length === 4 && (mode === 'on' || mode === 'off')
if (
  (process.argv.length !== 2 && command !== 'update' && !toggle) ||
  (toggle && process.env.CLAUDECODE) ||
  !process.stdin.isTTY ||
  !process.stdout.isTTY ||
  !process.stderr.isTTY
) {
  console.error('Use omb, omb claude on, omb claude off or omb update in a private terminal.')
  process.exit(1)
}
try {
  guard()
  checkPairShell()
  selectProfile()
  if (toggle) {
    installation()
    checkLauncher()
    setClaudeMode(mode)
    const profile = mode === 'on' ? 'OpenModelBridge' : 'original Claude Code'
    console.log(`OpenModelBridge is ${mode}. Reopen claude to use the ${profile} profile.`)
  } else if (command === 'update') await update()
  else await providerMenu(await ensure())
} catch (error) {
  // Never print control responses, terminal input or arbitrary exception details.
  console.error(error instanceof Error && error.message === versionError
    ? versionError
    : toggle ? 'Could not switch Claude Code profiles. Check the installation and terminal environment.'
    : command === 'update'
      ? 'Update blocked. Check the installation and terminal environment.'
      : 'Could not finish provider setup. Check the gateway and provider access.')
  process.exitCode = 1
}
