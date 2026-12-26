import { run } from './platform.js'

// Extend only after revalidating picker hooks, routing and tool confinement.
export const supported = '2.1.354'
export const versionError = 'Unsupported Claude Code. OpenCCModels requires ' + supported + '. Run occ update to check for compatibility.'

export function detectVersion(original: string) {
  try {
    const banner = run(original, '--version')
    const match = /^((?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}) \(Claude Code\)$/.exec(banner)
    if (match) return match[1]
  } catch {
    // Never echo output from a failed subprocess.
  }
  throw Error(versionError)
}

export function checkVersion(original: string) {
  if (detectVersion(original) !== supported) throw Error(versionError)
}
