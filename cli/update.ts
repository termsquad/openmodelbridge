import { ask } from './install.js'
import { detectVersion, installation } from './compatibility.js'
import { checkLauncher, checkPairShell, dir } from './platform.js'
import { control, ensure, json } from './runtime.js'
import { accountBuild } from './target.js'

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

export async function update() {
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
  if (blocked) console.log('Claude Code ' + Claude + ' requires a compatible update.')
  try {
    await ensure()
    const { Current, Latest, Problem } = await control<Offer>('latest')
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
    const result = await control<Offer>('upgrade', { Model: Latest, Claude })
    if (result.Problem) throw Error(result.Problem)
    if (json(dir + '/package.json').version !== Latest) throw Error()
    console.log('Updated OpenModelBridge to v' + Latest + '.')
    if (original && json(dir + '/package.json').claude !== detectVersion(original)) {
      console.error('Launch remains blocked until a compatible release is available.')
      process.exitCode = 1
    }
  } catch (e) {
    const reason = e instanceof Error ? problems[e.message] : undefined
    console.error(reason || 'Update could not be confirmed. Run omb update to check the installed version.')
    process.exitCode = 1
  }
}
