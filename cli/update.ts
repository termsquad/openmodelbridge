import { ask } from './install.js'
import { detectVersion } from './compatibility.js'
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
      return ' · Update available: v' + cache.Latest + ' · occ update'
  } catch {
    // The local cache is optional. Rendering never contacts npm.
  }
  return ''
}

const problems: Record<string, string> = {
  busy: 'Close all Claude sessions with /exit and finish any pending removal, then retry.',
  offline: 'Cannot reach npm or find a stable release. Try again later.',
  invalid: 'Package integrity or compatibility check failed. The installed version is unchanged.',
  rollback: 'Health checks or activation failed. The previous version was retained.',
  download: 'Download failed. The installed version is unchanged.',
  changed: 'The available release changed. Run occ update again.',
}

export async function update() {
  if (!accountBuild || process.argv.length !== 3 || !process.stdin.isTTY ||
      !process.stdout.isTTY || !process.stderr.isTTY || process.env.CLAUDECODE) {
    console.error('Use occ update in an independent interactive terminal.')
    process.exitCode = 1
    return
  }
  checkPairShell()
  checkLauncher()
  const installed = json(dir + '/package.json')
  if (installed.protocol !== '1') {
    console.error('This preview predates safe updates. Use its documented removal procedure.')
    process.exitCode = 1
    return
  }
  const original = json(dir + '/install.json').original
  const Claude = detectVersion(original)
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
      console.log('OpenCCModels v' + Current + ' is up to date.')
      return
    }
    console.log('OpenCCModels v' + Current + ' → v' + Latest)
    if ((await ask('Install this update? [y/N] ')).toLowerCase() !== 'y') return
    if (detectVersion(original) !== Claude) throw Error('changed')
    const result = await control<Offer>('upgrade', { Model: Latest, Claude })
    if (result.Problem) throw Error(result.Problem)
    if (json(dir + '/package.json').version !== Latest) throw Error()
    console.log('Updated OpenCCModels to v' + Latest + '.')
    if (json(dir + '/package.json').claude !== detectVersion(original)) {
      console.error('Launch remains blocked until a compatible release is available.')
      process.exitCode = 1
    }
  } catch (e) {
    const reason = e instanceof Error ? problems[e.message] : undefined
    console.error(reason || 'Update could not be confirmed. Run occ update to check the installed version.')
    process.exitCode = 1
  }
}
