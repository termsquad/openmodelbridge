import { spawn, spawnSync } from 'node:child_process'
import { readlinkSync } from 'node:fs'
import { createServer, Server } from 'node:net'
import { dir, node, profileDir } from './platform.js'
import { ensure } from './runtime.js'

const script = dir + '/dist/claude-transport.js'
const netns = () => readlinkSync('/proc/self/ns/net')

// Only the bound listener crosses the namespace boundary. The original CLI
// gets neither a credential nor a privileged descriptor.
function inside(original: string, host: string, args: string[]) {
  if (!process.send || netns() === host || process.env.CLAUDE_CONFIG_DIR !== profileDir)
    process.exit(1)
  const listener = createServer(socket => socket.destroy())
  listener.listen(19003, '127.0.0.1', () => process.send!('listener', listener))
  process.once('message', message => {
    if (message !== 'ready') process.exit(1)
    listener.close(() => {
      process.disconnect!()
      process.execve!(original, [original, ...args], process.env as Record<string, string>)
    })
  })
}

async function outside(original: string, args: string[]) {
  if (process.env.CLAUDE_CONFIG_DIR !== profileDir) throw Error()
  if (process.stdin.isTTY && process.stdout.isTTY && process.env.IS_DEMO !== '1' &&
      !args.includes('-p') && !args.includes('--print')) {
    const status = spawnSync(original, ['auth', 'status', '--json'], { encoding: 'utf8', timeout: 10000 })
    if (status.status === 1 && JSON.parse(status.stdout).loggedIn === false) {
      const login = spawnSync(original, ['auth', 'login'], { stdio: 'inherit' })
      if (login.status !== 0) throw Error()
    }
  }
  await ensure()
  const child = spawn('bwrap', [
    '--unshare-user', '--unshare-net', '--die-with-parent', '--bind', '/', '/',
    // The root bind is nodev. Node needs /dev/null for ignored child
    // descriptors, including the preference lock and authenticated helper.
    '--dev-bind', '/dev/null', '/dev/null',
    '--', node, script, 'inside', original, netns(), ...args,
  ], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'] })
  const timer = setTimeout(() => child.kill(), 8000)
  child.once('message', (message, handle) => {
    if (message !== 'listener' || !(handle instanceof Server)) return child.kill()
    const listener = handle
    listener.on('connection', socket => {
      const relay = spawn(dir + '/dist/protected', ['claude'], {
        cwd: dir, env: { PATH: '/usr/bin:/bin', LANG: 'C' },
        stdio: ['ignore', 'ignore', 'ignore', socket],
      })
      relay.on('error', () => socket.destroy())
      socket.destroy()
    })
    clearTimeout(timer)
    child.once('exit', () => listener.close())
    child.send('ready')
  })
  child.once('error', () => process.exit(1))
  child.once('exit', code => {
    clearTimeout(timer)
    process.exit(code ?? 1)
  })
}

if (process.argv[1] === script) {
  const [, , mode, original, ...args] = process.argv
  if (mode === 'inside') inside(original, args[0], args.slice(1))
  else if (mode === 'outside') await outside(original, args).catch(() => {
    console.error('OpenModelBridge could not establish the protected Claude connection.')
    process.exit(1)
  })
  else process.exit(1)
}
