import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

test('Linux setup reports the failed probe and checks Claude separately', t => {
  const dir = mkdtempSync(join(tmpdir(), 'omb-deps-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function probe(name) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { ${name} } from './dist/linux.js'; ${name}()`],
    { encoding: 'utf8', env: { HOME: dir, PATH: dir } })
    return result.status === 0 ? '' : result.stderr
  }
  assert.match(probe('checkPlatform'), /bwrap not found/)
  symlinkSync('/usr/bin/true', join(dir, 'bwrap'))
  assert.match(probe('checkPlatform'), /openssl not found/)
  symlinkSync('/usr/bin/true', join(dir, 'openssl'))
  assert.equal(probe('checkPlatform'), '')
  assert.match(probe('checkClaudeSandbox'), /Claude Code needs a compatible socat/)
  symlinkSync('/usr/bin/false', join(dir, 'socat'))
  assert.match(probe('checkClaudeSandbox'), /Claude Code needs a compatible socat/)
})
