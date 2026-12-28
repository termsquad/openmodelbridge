import { spawnSync } from 'node:child_process'
import { isDeepStrictEqual as same } from 'node:util'
import { existsSync } from 'node:fs'
import { preferences, removing } from './preferences.js'
import { dir, launcherPath, checkLauncher, lockFile } from './platform.js'
import { control, ensure, json } from './runtime.js'
import { installation } from './compatibility.js'
import { claudeMode } from './launcher.js'
import { ask, finish, finishDirectory, finalRemoval, recoverAddition } from './install.js'

export async function retire() {
  const end = lockFile('retire')
  let release: (() => void) | undefined
  try {
    if (!existsSync(dir + '/install.json') && !existsSync(removing) && !existsSync(finalRemoval)) return
    if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CLAUDECODE)
      throw Error('Use an independent interactive terminal.')
    if (existsSync(finalRemoval)) {
      console.log('Resuming removal.')
      return finishDirectory()
    }
    release = lockFile('sessions')
    recoverAddition()
    if (existsSync(removing)) {
      console.log('Resuming removal.')
      await finish()
    } else {
      await review((id, exact) => {
        // Only the consented migration needs to launch Claude. Recheck
        // exclusivity before verifying the result or retiring any files.
        release!()
        release = undefined
        try {
          return spawnSync(launcherPath(), ['--resume', id, '--model', exact], { stdio: 'inherit' }).status
        } finally {
          release = lockFile('sessions')
        }
      })
    }
  } finally {
    release?.()
    end()
  }
}

async function review(resume: (id: string, model: string) => number | null) {
  installation()
  checkLauncher()
  await ensure()
  const locked = await control('freeze')
  if (!json(dir + '/install.json').original) {
    if (Object.keys(locked.Sessions).length) throw Error('Unresolved Claude sessions.')
    const decision = await ask('Close other sessions. Continue removal? [yes/pending/cancel] ')
    if (decision === 'cancel') { await control('cancel'); return }
    if (decision !== 'yes') throw Error('No consent. Removal pending.')
    return preferences(() => finish())
  }
  const { listSessions, getSessionMessages } = await import('@anthropic-ai/claude-agent-sdk')
  const inventory = async () => (await listSessions()).map((s) => s.sessionId).sort()
  const ids = await inventory()
  const decision = await ask('Close other sessions. Continue removal? [yes/pending/cancel] ')
  if (decision === 'cancel') {
    await control('cancel')
    return
  }
  if (decision !== 'yes') throw Error('No consent. Removal pending.')
  const exact = 'claude-sonnet-4-6'
  for (const [id, rec] of Object.entries(locked.Sessions)) {
    if (rec.NativeOnly) continue
    if (!ids.includes(id)) throw Error('Unresolved session. Routing remains blocked.')
    const before = await getSessionMessages(id, { includeSystemMessages: true })
    if (!before.length) throw Error('Unresolved session. Routing remains blocked.')
    if (
      rec.Verified &&
      before.at(-1)?.type === 'assistant' &&
      (before.at(-1)?.message as any)?.model === exact
    )
      continue
    if (claudeMode() === 'off')
      throw Error('Removal pending. Run omb claude on and retry uninstall to resume this session in its own profile.')
    console.log(id + ' · ' + rec.Model + ' → ' + exact)
    const answer = await ask(
      'Anthropic may receive prior context and charge usage. Resume and type your own next message? [yes/pending/cancel] ',
    )
    if (answer === 'cancel') {
      await control('cancel')
      return
    }
    if (answer !== 'yes') throw Error('No consent. Removal pending.')
    await control('grant', { Session: id })
    let result, check
    try {
      result = resume(id, exact)
    } finally {
      check = await control('revoke')
    }
    const after = await getSessionMessages(id, { includeSystemMessages: true })
    const appended = after
      .slice(before.length)
      .filter((r) => r.type === 'user' || r.type === 'assistant')
    const last = appended.at(-1)
    if (
      result !== 0 ||
      !check.Sessions[id]?.NativeTurn ||
      !same(before, after.slice(0, before.length)) ||
      !appended.some((r) => r.type === 'user') ||
      last?.type !== 'assistant' ||
      (last.message as any)?.model !== exact ||
      (last.message as any)?.stop_reason !== 'end_turn'
    ) {
      throw Error('Session verification failed. Removal pending.')
    }
    await control('verify', { Session: id })
  }
  for (const id of ids) {
    if (Object.hasOwn(locked.Sessions, id) && !locked.Sessions[id].NativeOnly) continue
    const history = await getSessionMessages(id, { includeSystemMessages: true })
    if (
      !history.length ||
      history.some(
        (r) => r.type === 'assistant' && !String((r.message as any)?.model).startsWith('claude-'),
      )
    )
      throw Error('Unresolved history. Removal pending.')
  }
  if (!same(ids, await inventory())) throw Error('Session inventory changed. Removal pending.')
  await control('freeze')
  await preferences(() => finish())
}
