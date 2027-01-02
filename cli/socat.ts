import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Filled only by the Linux packager after building the pinned source.
const expected = '__SOCAT_SHA256__'
const payload = '__SOCAT_BYTES__'
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')

function compatible(file: string) {
  const result = spawnSync(file, ['-V'], { encoding: 'utf8', timeout: 3000 })
  return result.status === 0 && /^socat version 1\.(?:[78]|[1-9]\d+)\./m.test(result.stdout) &&
    ['UNIX', 'IP4', 'TCP', 'LISTEN'].every(flag => result.stdout.includes('#define WITH_' + flag + ' 1'))
}

// Setup probes a temporary copy. Launchers share a private, version-local
// executable published atomically under the existing session lock.
export function socatDirectory(parent: string, setup = false) {
  if (compatible('socat')) return ''
  try {
    const bytes = Buffer.from(payload, 'base64')
    if (digest(bytes) !== expected) throw Error()
    const base = setup ? mkdtempSync(join(parent, '.probe-')) : join(parent, 'sandbox-bin')
    try {
      mkdirSync(base, { recursive: true, mode: 0o700 })
      if (!lstatSync(base).isDirectory()) throw Error()
      const file = join(base, 'socat')
      if (!lstatSync(file, { throwIfNoEntry: false })) {
        const temp = mkdtempSync(join(base, '.stage-'))
        try {
          writeFileSync(join(temp, 'socat'), bytes, { mode: 0o500, flag: 'wx' })
          try { linkSync(join(temp, 'socat'), file) }
          catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
        } finally { rmSync(temp, { recursive: true, force: true }) }
      }
      if (!lstatSync(file).isFile() || digest(readFileSync(file)) !== expected || !compatible(file)) throw Error()
      return setup ? '' : base
    } finally { if (setup) rmSync(base, { recursive: true, force: true }) }
  } catch {
    throw Error('Activation blocked. Claude Code needs a compatible socat. The bundled copy failed verification or execution.')
  }
}
