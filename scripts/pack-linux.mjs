// Build in a clean staging directory so lab binaries and local files cannot leak into npm.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
const stage = mkdtempSync(join(tmpdir(), 'openmodelbridge-'))
const dist = join(stage, 'dist')
try {
  execFileSync('node_modules/.bin/tsc', ['--outDir', dist], { stdio: 'inherit' })
  execFileSync(process.execPath, ['scripts/build-native.mjs', dist], { stdio: 'inherit' })
  execFileSync(process.execPath, ['scripts/build-socat.mjs', dist], { stdio: 'inherit' })
  writeFileSync(join(dist, 'target.js'), 'export const accountBuild = true\n')
  // Keep the terminal transport independent of the npx cache.
  for (const file of ['codex-guest.mjs', 'codex-guest.py'])
    copyFileSync(join('scripts', file), join(dist, file))
  const ws = 'node_modules/ws'
  mkdirSync(join(dist, 'ws/lib'), { recursive: true })
  for (const file of ['LICENSE', 'package.json', 'index.js', ...readdirSync(ws + '/lib').map(f => 'lib/' + f)])
    copyFileSync(join(ws, file), join(dist, 'ws', file))
  chmodSync(join(dist, 'cli.js'), 0o755)
  execFileSync('go', [
    'build', '-trimpath', '-buildvcs=false', '-ldflags', '-s -w -X main.pairHome=@account',
    '-o', join(dist, 'gateway'), '.',
  ], {
    cwd: 'gateway', stdio: 'inherit',
    env: { ...process.env, GOOS: 'linux', GOARCH: 'amd64', CGO_ENABLED: '0', GOFLAGS: '' },
  })
  const plugin = createHash('sha256')
  const modules = readdirSync('plugin/hooks').filter(name => name !== 'hooks.json').sort()
  if (modules.some(name => !/^[a-zA-Z0-9_-]+\.js$/.test(name))) throw Error('Unsupported plugin file')
  for (const file of ['LICENSE', 'README.md', 'plugin/.claude-plugin/plugin.json',
                      'plugin/hooks/hooks.json', ...modules.map(name => 'plugin/hooks/' + name)]) {
    if (file.startsWith('plugin/')) plugin.update(readFileSync(file))
    mkdirSync(dirname(join(stage, file)), { recursive: true })
    copyFileSync(file, join(stage, file))
  }
  delete manifest.devDependencies
  delete manifest.scripts
  manifest.files.push('npm-shrinkwrap.json')
  if (process.argv[2] === '--release') delete manifest.private
  Object.assign(manifest, { os: ['linux'], cpu: ['x64'] })
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  // npm ignores package-lock.json inside a published CLI. Ship the tested
  // runtime graph so a new transitive release cannot break setup or recovery.
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  if (lock.version !== manifest.version) throw Error('Package lock version mismatch')
  for (const [path, dependency] of Object.entries(lock.packages)) {
    if (dependency.dev) delete lock.packages[path]
  }
  delete lock.packages[''].devDependencies
  writeFileSync(join(stage, 'npm-shrinkwrap.json'), JSON.stringify(lock) + '\n')
  const { supported, protocol } = await import(pathToFileURL(join(dist, 'compatibility.js')).href)
  writeFileSync(join(dist, 'package.json'), JSON.stringify({
    type: 'module', version: manifest.version, protocol, providers: 18, plugin: plugin.digest('hex'),
    claude: supported, node: manifest.engines.node, platform: 'linux-x64',
  }))
  execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', process.cwd()], {
    cwd: stage, stdio: 'inherit',
  })
} finally {
  rmSync(stage, { recursive: true, force: true })
}
