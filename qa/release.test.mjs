import test from 'node:test'
import assert from 'node:assert/strict'
import { channel } from '../scripts/channel.mjs'

test('stable and prerelease channels require the exact matching SemVer tag', () => {
  assert.equal(channel('0.2.0', 'v0.2.0', false), 'latest')
  assert.equal(channel('0.2.0-beta.1', 'v0.2.0-beta.1', true), 'beta')
  assert.equal(channel('0.2.0-rc.12', 'v0.2.0-rc.12', true), 'next')
  for (const version of ['01.0.0', '1.0', '1.2.3-00', '1.0.0-a..b', '1.2.3+build'])
    assert.throws(() => channel(version, 'v' + version, version.includes('-')))
  assert.throws(() => channel('1.0.0', 'v1.0.1', false))
  assert.throws(() => channel('1.0.0', 'v1.0.0', true))
  assert.throws(() => channel('1.0.0-rc.1', 'v1.0.0-rc.1', false))
})

test('npm entry point, lockfile and Claude plugin share the OpenModelBridge identity', async () => {
  const { readFile } = await import('node:fs/promises')
  const json = async (path) => JSON.parse(await readFile(new URL('../' + path, import.meta.url), 'utf8'))
  const pkg = await json('package.json')
  const lock = await json('package-lock.json')
  const plugin = await json('plugin/.claude-plugin/plugin.json')
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[''].version, pkg.version)
  const prerelease = pkg.version.split('-')[1]
  const expected = prerelease?.split('.')[0] === 'beta' ? 'beta' : prerelease ? 'next' : 'latest'
  assert.equal(channel(pkg.version, 'v' + pkg.version, Boolean(prerelease)), expected)
  for (const item of [pkg, lock, lock.packages[''], plugin])
    assert.equal(item.name, 'openmodelbridge')
  assert.deepEqual(pkg.bin, { openmodelbridge: 'dist/cli.js' })
  assert.deepEqual(lock.packages[''].bin, pkg.bin)
})
