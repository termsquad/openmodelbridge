import { run } from './platform.js'

// Extend only after revalidating picker hooks, routing and tool confinement.
export const supported = '2.1.354'
export const versionError = 'Unsupported Claude Code. OpenCCModels requires ' + supported + '.'

export function checkVersion(original: string) {
  try {
    if (run(original, '--version') === supported + ' (Claude Code)') return
  } catch {
    // Never echo output from a failed subprocess.
  }
  throw Error(versionError)
}
