import { release } from 'node:os'
import * as linux from './linux.js'

// WSL shares the Linux kernel API but needs independent host-boundary tests.
export function target(os: string, kernel: string) {
  if (os === 'linux' && /microsoft/i.test(kernel)) return 'wsl'
  return os
}
export function guard() {
  const name = target(process.platform, release())
  if (name !== 'linux' || process.arch !== 'x64')
    throw Error('Unsupported platform. This build requires native Linux x64.')
  linux.guard()
}
export const {
  codexGuest,
  privatePair,
  checkPairShell,
  selectProfile,
  launcherPath,
  originalCLI,
  installLauncher,
  linkClient,
  checkLauncher,
  lockFile,
  removeLauncher,
  execLocked,
  launchCommand,
  profileDir,
  dir,
  settings,
  cli,
  node,
  run,
  startGateway,
  stopGateway,
  profile,
  checkPlatform,
  checkCredentialMemory,
  service,
  provisionService,
} = linux
