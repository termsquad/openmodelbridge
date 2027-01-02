// Exercise the installed npm archive without modifying the host toolchain.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const dist = resolve(process.argv[2], 'dist')
const { socatDirectory } = await import(pathToFileURL(join(dist, 'socat.js')))
const source = join(dist, 'third-party/socat')
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex')
assert.equal(sha(join(source, 'socat-1.8.1.3.tar.bz2')), '25bc6476292b2e614220989c77b0b6fca87bb2525d9747b31a6639b1fb602418')
for (const name of ['COPYING', 'build.sh', 'README.md']) assert.ok(readFileSync(join(source, name)).length)
const temp = mkdtempSync(join(tmpdir(), 'omb-packed-'))
try {
  process.env.PATH = temp
  const bin = socatDirectory(temp)
  const file = join(bin, 'socat')
  assert.equal(sha(file) + '  socat\n', readFileSync(join(source, 'SHA256SUMS'), 'utf8'))
  symlinkSync('/usr/bin/true', join(temp, 'socat'))
  assert.equal(socatDirectory(temp), bin)
  process.env.PATH = bin
  assert.equal(socatDirectory(temp), '')
  process.env.PATH = temp
  chmodSync(file, 0o700)
  writeFileSync(file, 'damaged')
  assert.throws(() => socatDirectory(temp), /verification/)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
