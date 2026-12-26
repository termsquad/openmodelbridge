#!/usr/bin/env node
import { checkPairShell, guard, selectProfile } from './platform.js'
import { ensure } from './runtime.js'
import { providerMenu } from './install.js'
import { update } from './update.js'
import { versionError } from './compatibility.js'

if (
  (process.argv.length !== 2 && process.argv[2] !== 'update') ||
  !process.stdin.isTTY ||
  !process.stdout.isTTY ||
  !process.stderr.isTTY
) {
  console.error('Run omb without arguments in a private terminal.')
  process.exit(1)
}
try {
  guard()
  checkPairShell()
  selectProfile()
  if (process.argv[2] === 'update') await update()
  else await providerMenu(await ensure())
} catch (error) {
  // Never print control responses, terminal input or arbitrary exception details.
  console.error(error instanceof Error && error.message === versionError
    ? versionError
    : process.argv[2] === 'update'
      ? 'Update blocked. Check the installation and terminal environment.'
      : 'Could not finish provider setup. Check the gateway and provider access.')
  process.exitCode = 1
}
