import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkVersion, detectVersion } from '../dist/compatibility.js'
import { launchArgs } from '../dist/launcher.js'

test('recovering a second launcher never puts a conflicting executable on PATH', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'omb-recovery-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, '.local/bin')
  const app = join(home, '.local/share/openmodelbridge')
  const file = join(home, '.bashrc')
  const original = join(bin, 'codex')
  const pending = join(app, 'adding.json')
  const launcher = join(app, 'bin/codex')
  const target = join(app, 'dist/codex-launch.js')
  const env = { HOME: home, PATH: bin + ':/usr/bin:/bin' }
  const resolve = () => execFileSync('/bin/bash', ['-c', 'source ~/.bashrc; command -v codex'], { env, encoding: 'utf8' }).trim()
  const replay = () => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { recoverAddition } from '${new URL('../dist/install.js', import.meta.url)}'; recoverAddition()`],
    { env, encoding: 'utf8' })
  for (const dir of [bin, app + '/bin', app + '/dist']) mkdirSync(dir, { recursive: true })
  for (const path of [original, target, launcher]) writeFileSync(path, '#!/bin/sh\n', { mode: 0o700 })
  symlinkSync(app + '/dist/launch.js', bin + '/claude')
  symlinkSync(app + '/dist/omb.js', bin + '/omb')
  writeFileSync(file, '# retained\n')
  writeFileSync(app + '/install.json', JSON.stringify({ original: '/opt/claude' }))
  writeFileSync(pending, JSON.stringify({ client: 'codex', original, file }))
  assert.match(replay().stderr, /Launcher path is in use/)
  assert.equal(resolve(), original)
  assert.equal(readFileSync(file, 'utf8'), '# retained\n')
  assert.equal(existsSync(app + '/shell.json'), false)
  assert.ok(existsSync(pending))
  // Replay after a second interruption between symlink creation and PATH setup.
  rmSync(launcher)
  symlinkSync(target, launcher)
  assert.equal(replay().status, 0)
  assert.equal(resolve(), launcher)
  assert.equal(existsSync(pending), false)
})

test('Claude banners identify versions but cannot establish capabilities', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'omb-version-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const executable = join(dir, 'fixture')
  const banner = (value) => writeFileSync(
    executable,
    `#!/bin/sh\n[ "$1" = --version ] || exit 1\necho '${value}'\n`,
    { mode: 0o700 },
  )
  assert.throws(() => checkVersion(executable), /Unsupported Claude Code/)
  for (const value of ['2.1.355 (Claude Code)', '2.1.3540 (Claude Code)', '2.1.354 unknown', '']) {
    banner(value)
    assert.throws(() => checkVersion(executable), /Unsupported Claude Code/)
  }
  banner('2.1.354 (Claude Code)')
  assert.throws(() => checkVersion(executable), /Required option/)
  banner('2.1.355 (Claude Code)')
  assert.equal(detectVersion(executable), '2.1.355')
  for (const bad of ['02.1.354', '2.1.0354', '2.1.355-beta', '2.1', '2.1.354\nother']) {
    banner(bad + ' (Claude Code)')
    assert.throws(() => detectVersion(executable), /Unsupported Claude Code/)
  }
})

test('the command-line policy pins tool confinement without excluding project settings', () => {
  const [flag, raw] = launchArgs(['--resume', 'id'], [], {})
  const { sandbox, permissions } = JSON.parse(raw)
  assert.equal(flag, '--settings')
  assert.equal(sandbox.enabled, true)
  assert.equal(sandbox.failIfUnavailable, true)
  assert.equal(sandbox.autoAllowBashIfSandboxed, false)
  assert.equal(sandbox.allowUnsandboxedCommands, false)
  assert.equal(sandbox.network.allowAllUnixSockets, false)
  assert.ok(sandbox.filesystem.denyRead.some(path => path.endsWith('/openmodelbridge')))
  assert.ok(permissions.deny.some(rule => rule.includes('openmodelbridge-claude')))
  for (const sandbox of [{ enabled: false }, { excludedCommands: ['bash'] }, null])
    assert.throws(() => launchArgs(['--settings', JSON.stringify({ sandbox })], [], {}))
  const extra = { permissions: { deny: ['Read(.env)'], defaultMode: 'plan' } }
  const merged = JSON.parse(launchArgs(['--settings', JSON.stringify(extra)], [], {})[1])
  assert.ok(merged.permissions.deny.includes('Read(.env)'))
  assert.equal(merged.permissions.defaultMode, 'plan')
})

test('off keeps tool isolation without injecting any integration settings', () => {
  const args = ['--continue', '-p', 'one two']
  const result = launchArgs(['--settings', '{"theme":"dark"}', ...args], null, {})
  assert.deepEqual(result.slice(2), args)
  const { sandbox, permissions, ...user } = JSON.parse(result[1])
  assert.deepEqual(user, { theme: 'dark' })
  assert.equal(sandbox.allowUnsandboxedCommands, false)
  assert.ok(permissions.deny.some(rule => rule.includes('openmodelbridge-claude')))
  assert.throws(() => launchArgs(['--settings', '{"sandbox":{"enabled":false}}'], null, {}))
  for (const flag of ['--model', '--fallback-model']) {
    assert.throws(() => launchArgs([flag, 'omb/ci/shared'], null, {}))
    assert.throws(() => launchArgs([flag + '=omb/ci/shared'], null, {}))
  }
  assert.throws(() => launchArgs(['--settings', '{"model":"omb/ci/shared"}'], null, {}))
})

test('launcher preserves ordinary arguments and settings while pinning transport', () => {
  const ordinary = ['--resume', 'session-id', '-p', 'one two', '--', '--settings']
  const result = launchArgs(ordinary, ['omb/ci/shared'], { NO_PROXY: 'internal' })
  assert.deepEqual(result.slice(2), ordinary)
  assert.equal(result[0], '--settings')
  const settings = JSON.parse(result[1])
  assert.equal(settings.env.ANTHROPIC_BASE_URL, 'https://127.0.0.1:19003')
  assert.equal(settings.env.CLAUDE_CODE_USE_BEDROCK, '0')
  assert.equal(settings.env.CLAUDE_CODE_DISABLE_REPLAYED_THINKING_PROBE, '1')
  assert.ok(settings.env.NO_PROXY.includes('internal'))
  assert.equal(settings.modelOverrides['omb/ci/shared'], 'omb/ci/shared')
  assert.equal(settings.env.ANTHROPIC_API_KEY, undefined)
  assert.equal(settings.env.CLAUDE_CODE_CLIENT_KEY, undefined)
  assert.equal(settings.env.CLAUDE_CODE_CLIENT_CERT, undefined)
  const custom = launchArgs(
    ['--settings', '{"theme":"dark","env":{"MY_OPTION":"1"}}', '--continue'],
    [],
    {},
  )
  assert.equal(JSON.parse(custom[1]).theme, 'dark')
  assert.equal(JSON.parse(custom[1]).env.MY_OPTION, '1')
  assert.deepEqual(custom.slice(2), ['--continue'])
  assert.deepEqual(
    launchArgs(['--settings={}', '--setting-sources=user,project', '/model'], [], {}).slice(2),
    ['--setting-sources=user,project', '/model'],
  )
  for (const flags of [
    ['--settings'],
    ['--settings', 'bad'],
    ['--settings', '{"env":{"CLAUDE_CODE_DISABLE_REPLAYED_THINKING_PROBE":"0"}}'],
    ['--settings=broken'],
    ['--setting-sources=project'],
    ['--settings', './personal.json'],
    ['--settings', '{"env":{"CLAUDE_CONFIG_DIR":"/tmp/alternate"}}'],
    ['--settings', '{"env":{"CLAUDE_CODE_CLIENT_KEY":"/tmp/alternate"}}'],
    ['--settings', '{}', '--settings', '{}'],
    ['--settings', '{"env":{"ANTHROPIC_BASE_URL":"https://other.invalid"}}'],
  ])
    assert.throws(() => launchArgs(flags, [], {}))
})

test('personal Claude settings are not project settings when setup starts at HOME', t => {
  const home = mkdtempSync(join(tmpdir(), 'omb-home-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const project = join(home, 'work')
  const original = join(home, 'tools')
  for (const path of [home, project]) mkdirSync(join(path, '.claude'), { recursive: true })
  mkdirSync(original)
  symlinkSync('/usr/bin/true', join(original, 'claude'))
  const personal = join(home, '.claude/settings.json')
  writeFileSync(personal, '{"language":"English"}')
  const probe = cwd => spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { originalCLI } from '${new URL('../dist/linux.js', import.meta.url)}'; originalCLI()`],
  { cwd, env: { HOME: home, PATH: home + '/.local/bin:' + original }, encoding: 'utf8' })
  assert.equal(probe(home).status, 0)
  assert.equal(probe(project).status, 0)
  for (const name of ['settings.json', 'settings.local.json']) {
    const file = join(project, '.claude', name)
    symlinkSync(personal, file)
    assert.match(probe(project).stderr, /Project Claude settings/)
    rmSync(file)
  }
  assert.equal(readFileSync(personal, 'utf8'), '{"language":"English"}')
})

test('mandatory sandbox refusal uses the structured startup result before any turn', async () => {
  const { sandboxRefused } = await import('../dist/compatibility.js')
  const result = { type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0,
    startup_failure_reason: 'sandbox_required_unavailable', errors: ['Localised diagnostic'] }
  const check = (change = {}, status = 1) => sandboxRefused(status, JSON.stringify({ ...result, ...change }))
  assert.equal(check(), true)
  assert.equal(check({}, 0), false)
  assert.equal(check({}, null), false)
  for (const change of [{ type: 'assistant' }, { subtype: 'success' }, { is_error: false }, { num_turns: 1 },
    { startup_failure_reason: undefined }, { startup_failure_reason: 'login_required' }])
    assert.equal(check(change), false)
  assert.equal(sandboxRefused(1, 'Sandbox required but unavailable'), false)
  assert.equal(sandboxRefused(1, '{}\n' + JSON.stringify(result)), false)
})
