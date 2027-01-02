import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dist = process.argv[2] || 'dist'
const work = mkdtempSync(join(tmpdir(), 'omb-socat-'))
try {
  const file = join(work, 'socat')
  execFileSync('/bin/bash', ['third-party/socat/build.sh', file], { stdio: 'inherit' })
  const bytes = readFileSync(file)
  const hash = createHash('sha256').update(bytes).digest('hex')
  // Existing updaters retain top-level JS modules across runtime exchanges.
  const module = join(dist, 'socat.js')
  const template = readFileSync(module, 'utf8')
  if (!template.includes('__SOCAT_SHA256__') || !template.includes('__SOCAT_BYTES__')) throw Error('Recompile first')
  writeFileSync(module, template.replace('__SOCAT_SHA256__', hash).replace('__SOCAT_BYTES__', bytes.toString('base64')))
  const source = join(dist, 'third-party/socat')
  cpSync('third-party/socat', source, { recursive: true })
  writeFileSync(join(source, 'SHA256SUMS'), hash + '  socat\n')
} finally {
  rmSync(work, { recursive: true, force: true })
}
