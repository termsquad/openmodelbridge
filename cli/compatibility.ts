import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { dir, profile, run } from './platform.js'
import { validatePlugin } from './plugin.js'
import { json, write } from './runtime.js'

export const protocol = '2'
export function installation() {
  const installed = json(dir + '/package.json')
  if (installed.protocol !== protocol)
    throw Error('Existing installation uses an incompatible format. Use its original package for removal.')
  return installed
}

// Protocol 2 gateways compare this wire value with the candidate manifest.
// Keep the original value for upgrades from 0.2.2. It never gates a CLI.
export const supported = '2.1.354'
export const versionError = 'Unsupported Claude Code. OpenModelBridge requires a recognizable Claude Code executable.'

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

function identity(original: string) {
  const path = realpathSync(original)
  const s = statSync(path, { bigint: true })
  if (!s.isFile() || s.mode & 0o022n || ![0n, BigInt(process.getuid!())].includes(s.uid)) throw Error(versionError)
  return [path, s.dev, s.ino, s.ctimeNs, s.size].join(':')
}

// A diagnostic string or an unrelated startup failure cannot prove refusal.
export function sandboxRefused(status: number | null, stdout: string) {
  if (status !== 1) return false
  try {
    const r = JSON.parse(stdout)
    return r.type === 'result' && r.subtype === 'error_during_execution' && r.is_error === true &&
      r.num_turns === 0 && r.startup_failure_reason === 'sandbox_required_unavailable'
  } catch { return false }
}

export function checkVersion(original: string) {
  let key: string
  try { key = identity(original) } catch { throw Error(versionError) }
  const version = detectVersion(original)
  const dist = dir + '/dist'
  const cache = dist + '/claude-capabilities.json'
  const installed = existsSync(dist + '/plugin/hooks/register.js')
  if (installed && existsSync(cache)) {
    const saved = json(cache)
    if (saved.structuredRefusal === true && saved.key === key && saved.version === version && identity(original) === key) return
  }
  const cwd = mkdtempSync('/tmp/omb-claude-')
  try {
    const env = { HOME: cwd, TMPDIR: cwd, CLAUDE_CONFIG_DIR: join(cwd, '.claude'), PATH: '/usr/local/bin:/usr/bin:/bin',
      DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }
    const options = { cwd, env, timeout: 10000, encoding: 'utf8' as const }
    const help = spawnSync(original, ['--help'], options)
    for (const flag of ['--settings', '--plugin-dir', '--session-id', '--resume', '--model', '--include-hook-events'])
      if (help.status !== 0 || !help.stdout.split(/[\s,=]+/).includes(flag))
        throw Error('Unsupported Claude Code. Required option unavailable: ' + flag)
    // An empty PATH must make the CLI refuse a mandatory sandbox before a turn.
    const settings = JSON.stringify({ sandbox: profile({}).sandbox })
    const probe = spawnSync('bwrap', ['--unshare-user', '--unshare-net', '--ro-bind', '/', '/',
      '--dev', '/dev', '--bind', cwd, cwd, '--setenv', 'PATH', cwd, '--', original, '--settings', settings,
      '-p', 'probe', '--verbose', '--output-format', 'stream-json', '--include-hook-events'], options)
    if (!sandboxRefused(probe.status, probe.stdout))
      throw Error('Unsupported Claude Code. Cannot verify mandatory sandbox refusal when dependencies are absent.')
    if (installed) {
      cpSync(dist + '/plugin', cwd + '/plugin', { recursive: true })
      try { validatePlugin(cwd, original) }
      catch { throw Error('Unsupported Claude Code. Offline plugin validation or command tests failed.') }
      if (identity(original) !== key) throw Error(versionError)
      write(cache, { key, version, structuredRefusal: true })
    }
  } finally { rmSync(cwd, { force: true, recursive: true }) }
}
