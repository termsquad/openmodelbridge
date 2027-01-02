import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { cli, node, privatePair } from './platform.js'
import { accountBuild } from './target.js'

// Run only against an inactive runtime. An invalid argument exercises each
// command handler without invoking the controller, the UI or inference.
const smoke = `
import { expect, test } from 'claude-code/testing'
test('OpenModelBridge commands', async ($) => {
  for (const command of ['providers', 'status-line']) {
    const reply = await $.command.run({ command, args: 'not-a-valid-option' })
    expect(reply.isTextDisplayOnly).toBe(true)
  }
})
`

export function preparePlugin(dist: string, original: string) {
  const root = join(dist, 'plugin')
  const hooks = join(root, 'hooks')
  const manifest = readFileSync(join(root, '.claude-plugin/plugin.json'))
  const config = readFileSync(join(hooks, 'hooks.json'))
  const info = JSON.parse(manifest.toString())
  const spec = JSON.parse(config.toString())
  if (!isAbsolute(original) || info.name !== 'openmodelbridge' || !info.version ||
      Object.keys(spec).join() !== 'modules' || !Array.isArray(spec.modules) ||
      spec.modules.length !== 1 || spec.modules[0] !== './register.js') throw Error()
  const files = readdirSync(hooks).filter(name => name !== 'hooks.json').sort()
  const hash = createHash('sha256').update(manifest).update(config)
  for (const file of files) {
    if (!/^[a-zA-Z0-9_-]+\.js$/.test(file)) throw Error()
    hash.update(readFileSync(join(hooks, file)))
  }
  if (accountBuild && hash.digest('hex') !== JSON.parse(readFileSync(join(dist, 'package.json'), 'utf8')).plugin)
    throw Error()

  const js = join(hooks, 'register.js')
  const source = readFileSync(js, 'utf8')
  if (!source.includes('__NODE__') || !source.includes('__CLI__')) throw Error()
  writeFileSync(js, source.replaceAll('__NODE__', node).replaceAll('__CLI__', cli)
    .replace('Native subscription (simulated)', privatePair ? 'Check subscription with /status' : 'Native subscription (simulated)'))

  validatePlugin(dist, original)
}

export function validatePlugin(dist: string, original: string) {
  const root = join(dist, 'plugin')
  // Never run validation against the user's login, session history or project.
  const home = mkdtempSync(join(dist, '.validation-'))
  const test = join(root, 'commands.test.ts')
  try {
    writeFileSync(test, smoke, { flag: 'wx', mode: 0o600 })
    for (const op of ['validate', 'test']) {
      execFileSync(original, ['plugin', op, root], {
        cwd: home, stdio: 'ignore', timeout: 10000,
        env: {
          HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'),
          PATH: dirname(node) + ':/usr/bin:/bin',
          DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        },
      })
    }
  } finally {
    rmSync(test, { force: true })
    rmSync(home, { recursive: true, force: true })
  }
}
