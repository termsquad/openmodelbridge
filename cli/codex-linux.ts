// External-only research launcher. The account package does not activate this path.
import { spawn } from 'node:child_process'
import { accessSync, constants, globSync, lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { createServer, Server } from 'node:net'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codexVersion } from './codex.js'
import { relayCodex } from './codex-relay.js'
import type { CodexPicker } from './codex-picker.js'
import { checkPairShell, codexGuest, dir, guard, home, lab, privatePair, run } from './linux.js'
import { accountBuild } from './target.js'

const namespace = () => readlinkSync('/proc/self/ns/net')
const helper = fileURLToPath(import.meta.url)
const privateProbe = codexGuest && privatePair && !accountBuild

// A fork can reference earlier ancestors. Resolve only IDs verified by
// the supervisor at each handoff. Never mount the native profile.
export function approvedRollout(root: string, id: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw Error('Invalid thread ID.')
  const suffix = '-' + id + '.jsonl'
  const matches = globSync('????/??/??/rollout-*' + suffix, { cwd: root })
  const timestamp = /^\d{4}\/\d\d\/\d\d\/rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d$/
  if (matches.length !== 1 || !timestamp.test(matches[0].slice(0, -suffix.length)))
    throw Error('Missing or ambiguous thread history.')
  const source = root + '/' + matches[0]
  const stat = lstatSync(source)
  if (realpathSync(source) !== source || !stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!())
    throw Error('Unsafe thread history.')
  return matches[0]
}

export function externalServer(binary: string, picker: CodexPicker) {
  guard()
  checkPairShell()
  const profile = home + '/.local/share/openmodelbridge-codex'
  const cwd = process.cwd()
  if ((!lab && (!privateProbe || picker.externalResume)) || realpathSync(binary) !== binary || realpathSync(profile) !== profile ||
      process.env.CODEX_HOME !== profile || cwd === '/' || cwd.startsWith(home + '/') ||
      home.startsWith(cwd + '/') || cwd === home) throw Error('Invalid external profile.')
  if (lstatSync(profile + '/auth.json', { throwIfNoEntry: false })) throw Error('External profile has credentials.')
  codexVersion(run(binary, '--version'))
  const history: string[] = []
  const resume = picker.externalResume
  const chain = resume ? [resume.id, resume.parent, ...resume.ancestors ?? []] : []
  // Codex records absolute rollout paths. Inside the namespace the original
  // path points to the external profile, never to the native profile.
  const target = resume ? home + '/.local/share/openmodelbridge-codex-native' : profile
  if (resume) {
    const root = target + '/sessions'
    const index = home + '/.local/share/codex-conversation'
    const stat = lstatSync(index)
    if (!stat.isDirectory() || stat.uid !== process.getuid!() || stat.mode & 0o077 ||
        realpathSync(index) !== index) throw Error('Unsafe conversation index.')
    history.push('--bind', index, index, '--tmpfs', root)
    for (const id of chain) {
      const source = root + '/' + approvedRollout(root, id)
      history.push(id === resume.id ? '--bind' : '--ro-bind', source, source)
    }
  }
  const child = spawn('bwrap', [
    '--unshare-user', '--unshare-net', '--unshare-pid', '--die-with-parent',
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
    '--tmpfs', '/tmp', '--tmpfs', '/var/tmp', '--tmpfs', home,
    ...(privateProbe ? ['--tmpfs', '/home', '--ro-bind', dirname(helper), dirname(helper),
      '--ro-bind', dirname(binary), dirname(binary)] : []),
    '--bind', profile, profile, ...(resume ? ['--bind', profile, target] : []),
    ...history, '--bind', cwd, cwd, '--chdir', cwd,
    '--', process.execPath, helper, binary, namespace(), ...chain,
  ], {
    env: { HOME: home, CODEX_HOME: target, PATH: '/usr/local/bin:/usr/bin:/bin',
      LANG: 'C.UTF-8', TMPDIR: '/var/tmp', TERM: 'xterm-256color' },
    stdio: ['pipe', 'pipe', 'ignore', 'ipc'],
  })
  const timer = setTimeout(() => child.kill(), 8000)
  child.once('message', (message, handle) => {
    if (message !== 'listener' || !(handle instanceof Server)) return child.kill()
    const close = relayCodex(handle, picker)
    child.once('exit', close)
    clearTimeout(timer)
    child.send('ready')
  })
  child.once('exit', () => clearTimeout(timer))
  return child
}

// Transfer the bound socket over inherited IPC, never a path, secret or port
// on the host network. No connection is accepted until the parent is ready.
if (process.argv[1] === helper) {
  const chain = process.argv.slice(4)
  if ((!lab && (!privateProbe || chain.length)) || !process.send || chain.length === 1 || namespace() === process.argv[3])
    process.exit(1)
  guard()
  checkPairShell()
  const profile = process.env.CODEX_HOME!
  for (const path of [dir, home + '/.codex', profile + '/auth.json'])
    if (lstatSync(path, { throwIfNoEntry: false })) process.exit(1)
  if (chain.length) {
    const root = profile + '/sessions'
    if (globSync('**/*.jsonl', { cwd: root }).length !== chain.length) process.exit(1)
    accessSync(root + '/' + approvedRollout(root, chain[0]), constants.W_OK)
    for (const id of chain.slice(1)) {
      const parent = root + '/' + approvedRollout(root, id)
      accessSync(parent, constants.R_OK)
      try {
        accessSync(parent, constants.W_OK)
        process.exit(1)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EROFS') throw error
      }
    }
  }
  const listener = createServer(socket => socket.destroy())
  listener.listen(19011, '127.0.0.1', () => process.send!('listener', listener))
  process.once('message', message => {
    if (message !== 'ready') process.exit(1)
    listener.close(() => {
      process.disconnect!()
      const binary = process.argv[2]
      process.execve!(binary, [binary, 'app-server', '--stdio'], process.env as Record<string, string>)
    })
  })
}
