import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { validateRelease } from '../scripts/release.mjs'

test('only canonical stable releases with matching tags are publishable', () => {
  for (const version of ['0.2.0', '0.2.1', '0.3.0'])
    validateRelease(version, 'v' + version, false)
  for (const version of ['01.0.0', '1.0', '1.2.3-00', '1.0.0+build', '1.2.3\n',
    '0.2.0-beta.1', '0.2.0-alpha', '0.2.0-experimental.10', '0.2.0-rc.1', '0.2.0-anything']) {
    for (const flag of [false, true])
      assert.throws(() => validateRelease(version, 'v' + version, flag))
  }
  assert.throws(() => validateRelease('1.0.0', 'v1.0.1', false))
  assert.throws(() => validateRelease('1.0.0', 'v1.0.0', true))
  assert.throws(() => validateRelease('1.0.0', 'v1.0.0', undefined))
})

test('the release workflow publishes the verified artifact only under latest', async () => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  assert.match(workflow, /PRERELEASE: \$\{\{ github\.event\.release\.prerelease \}\}/)
  assert.match(workflow, /validateRelease\(version, process\.env\.TAG, JSON\.parse\(process\.env\.PRERELEASE\)\)/)
  assert.match(workflow, /publish:\n    needs: package/)
  assert.doesNotMatch(workflow, /CHANNEL|--tag\s+(?!latest\b)\S+/)
  const verify = workflow.indexOf('cmp "$archive" "public/$archive"')
  assert.ok(verify > workflow.indexOf('npm publish') && verify < workflow.indexOf('npm dist-tag rm'))
  assert.match(workflow, /const \{ latest, \.\.\.obsolete \}/)
  const commands = workflow.match(/^\s*npm publish .*$/gm)
  assert.deepEqual(commands?.map(line => line.trim()), [
    'npm publish ./openmodelbridge-*.tgz --ignore-scripts --access public --provenance --tag latest --registry=https://registry.npmjs.org',
  ])
})

test('npm entry point, lockfile and Claude plugin share the OpenModelBridge identity', async () => {
  const json = async (path) => JSON.parse(await readFile(new URL('../' + path, import.meta.url), 'utf8'))
  const pkg = await json('package.json')
  const lock = await json('package-lock.json')
  const plugin = await json('plugin/.claude-plugin/plugin.json')
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[''].version, pkg.version)
  validateRelease(pkg.version, 'v' + pkg.version, false)
  for (const item of [pkg, lock, lock.packages[''], plugin])
    assert.equal(item.name, 'openmodelbridge')
  assert.deepEqual(pkg.bin, { openmodelbridge: 'dist/cli.js' })
  assert.deepEqual(lock.packages[''].bin, pkg.bin)
})
