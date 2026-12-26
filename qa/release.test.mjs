import test from 'node:test'
import assert from 'node:assert/strict'
import { channel } from '../scripts/channel.mjs'

test('stable and prerelease channels require the exact matching SemVer tag', () => {
  assert.equal(channel('0.2.0', 'v0.2.0', false), 'latest')
  assert.equal(channel('0.2.0-rc.12', 'v0.2.0-rc.12', true), 'next')
  for (const version of ['01.0.0', '1.0', '1.2.3-00', '1.0.0-a..b', '1.2.3+build'])
    assert.throws(() => channel(version, 'v' + version, version.includes('-')))
  assert.throws(() => channel('1.0.0', 'v1.0.1', false))
  assert.throws(() => channel('1.0.0', 'v1.0.0', true))
  assert.throws(() => channel('1.0.0-rc.1', 'v1.0.0-rc.1', false))
})
