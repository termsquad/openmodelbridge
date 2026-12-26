import { dir, run } from './platform.js'
import { json } from './runtime.js'

// A compatible installation exchanges the plugin and runtime together.
export const protocol = '2'
export function installation() {
  const installed = json(dir + '/package.json')
  if (installed.protocol !== protocol)
    throw Error('Existing installation uses an incompatible format. Use its original package for removal.')
  return installed
}

// Extend only after revalidating picker hooks, routing and tool confinement.
export const supported = '2.1.354'
export const versionError = 'Unsupported Claude Code. OpenModelBridge requires ' + supported + '. Run omb update to check for compatibility.'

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
