import { ask } from './install.js'
import { detectVersion, installation } from './compatibility.js'
import { checkLauncher, checkPairShell, dir, lockFile } from './platform.js'
import { control, ensure, json } from './runtime.js'
import { accountBuild } from './target.js'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { migrateTransport } from './migrate-transport.js'

type Offer = { Current: string; Latest: string; Problem: string }

export function notice() {
  try {
    const cache = json(dir + '/updates.json')
    if (cache.Current === json(dir + '/package.json').version &&
        typeof cache.Latest === 'string' && /^\d+\.\d+\.\d+$/.test(cache.Latest) &&
        Date.now() - cache.Checked * 1000 < 6 * 3600000)
      return ' · Update available: v' + cache.Latest + ' · omb update'
  } catch {
    // The local cache is optional. Rendering never contacts npm.
  }
  return ''
}

const problems: Record<string, string> = {
  busy: 'Close all Claude sessions and Codex terminals with /exit and finish any pending removal, then retry.',
  offline: 'Cannot reach npm or find a stable release. Try again later.',
  invalid: 'Package integrity or compatibility check failed. The installed version is unchanged.',
  rollback: 'Health checks or activation failed. The previous version was retained.',
  download: 'Download failed. The installed version is unchanged.',
  changed: 'The available release changed. Run omb update again.',
}

export async function update(recovery = false) {
  if (!accountBuild || process.argv.length !== 3 || !process.stdin.isTTY ||
      !process.stdout.isTTY || !process.stderr.isTTY || process.env.CLAUDECODE) {
    console.error('Use omb update in an independent interactive terminal.')
    process.exitCode = 1
    return
  }
  checkPairShell()
  checkLauncher()
  const installed = installation()
  const original = json(dir + '/install.json').original
  const currentCLI = () => original ? detectVersion(original) : installed.claude
  const Claude = currentCLI()
  const blocked = installed.claude !== Claude
  const legacy = recovery && installed.version === '0.2.0'
  const release = legacy ? lockFile('retire') : undefined
  const request = async (Op: string, fields: Record<string, string> = {}) => {
    if (!legacy) return control<Offer>(Op, fields)
    const result = spawnSync(fileURLToPath(new URL('./gateway', import.meta.url)), [dir, '--recover'], {
      input: JSON.stringify({ Op, ...fields }), encoding: 'utf8', timeout: 60000,
    })
    if (result.status !== 0) throw Error('busy')
    return JSON.parse(result.stdout) as Offer
  }
  if (blocked) console.log('Claude Code ' + Claude + ' requires a compatible update.')
  try {
    if (!legacy) {
      const state = await ensure()
      if (recovery && !state.ProtectionBlocked) migrateTransport()
    }
    const { Current, Latest, Problem } = await request('latest')
    if (Problem) throw Error(Problem)
    if (!Latest) {
      if (blocked) {
        console.error('No newer stable release. Launch remains blocked.')
        process.exitCode = 1
        return
      }
      console.log('OpenModelBridge v' + Current + ' is up to date.')
      return
    }
    console.log('OpenModelBridge v' + Current + ' → v' + Latest)
    if ((await ask('Install this update? [y/N] ')).toLowerCase() !== 'y') return
    if (currentCLI() !== Claude) throw Error('changed')
    const result = await request('upgrade', { Model: Latest, Claude })
    if (result.Problem) throw Error(result.Problem)
    if (json(dir + '/package.json').version !== Latest) throw Error()
    if (legacy) {
      const state = await ensure()
      if (state.ProtectionBlocked) {
        console.error('Protected memory unavailable. Run npx openmodelbridge@latest update to finish migration.')
        process.exitCode = 1
        return
      }
      migrateTransport()
    }
    console.log('Updated OpenModelBridge to v' + Latest + '.')
    if (original && json(dir + '/package.json').claude !== detectVersion(original)) {
      console.error('Launch remains blocked until a compatible release is available.')
      process.exitCode = 1
    }
  } catch (e) {
    const reason = e instanceof Error ? problems[e.message] : undefined
    console.error(reason || 'Update could not be confirmed. Run omb update to check the installed version.')
    process.exitCode = 1
  } finally {
    release?.()
  }
}
