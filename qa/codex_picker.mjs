// Guest only. The parent passes one connected, peer-checked Unix socket.
import { spawn } from 'node:child_process'
import { writeSync } from 'node:fs'
import { createServer } from 'node:http'
import { Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { WebSocketServer } from 'ws'
import { CodexPicker } from './codex-picker.js'
import { externalServer } from './codex-linux.js'
import { control } from './runtime.js'

const server = createServer()
const sockets = new WebSocketServer({ server, perMessageDeflate: false })
const peer = new Socket({ fd: Number(process.argv[2]), readable: true, writable: true })
sockets.once('connection', socket => {
  const confined = process.argv.at(-1) === 'confined'
  const supervisor = Number(process.argv[5])
  const forks = supervisor ? {
    nativeProvider: process.argv[6],
    nativeCatalog: JSON.parse(process.argv[7]),
    resume: process.argv[8] ? { id: process.argv[8], parent: process.argv[9],
      ancestors: process.argv.slice(10, confined ? -1 : undefined) } : undefined,
    handoff: async (thread, model) => {
      writeSync(supervisor, JSON.stringify({ thread, model }) + '\n')
      // The parent retires this guest client. Never forward another turn.
      await new Promise(() => {})
    },
  } : undefined
  const picker = new CodexPicker(async (op, fields) => {
    await control(op, fields)
    console.log('verified control', op)
  }, undefined, process.argv[4], forks)
  const proc = confined
    ? externalServer(process.argv[3], picker)
    : spawn(process.argv[3], ['app-server', '--stdio'], { stdio: ['pipe', 'pipe', 'ignore'] })
  const methods = new Map()
  let queue = Promise.resolve()
  function forward(side, line) {
    queue = queue.then(async () => {
      const message = JSON.parse(line)
      if ((forks || process.argv[5] === 'confined') && message.id != null) {
        if (side === 'client' && message.method) methods.set(message.id, message.method)
        if (side === 'server' && !message.method) {
          const method = methods.get(message.id)
          methods.delete(message.id)
          if (message.error && /^[a-zA-Z/]+$/.test(method)) console.log('RPC error', method, message.error.code)
        }
      }
      const local = await picker.receive(side, message)
      if (local === false) return
      if (local && 'error' in local) return socket.send(JSON.stringify(local))
      if (side === 'server') socket.send(line)
      else proc.stdin.write(line + '\n')
      if (local) socket.send(JSON.stringify(local))
    }).catch(() => {
      console.error('picker channel refused', side)
      process.exit(1)
    })
  }
  socket.on('message', data => forward('client', data.toString()))
  createInterface({ input: proc.stdout }).on('line', line => forward('server', line))
  socket.on('close', () => proc.stdin.end())
  proc.on('exit', () => socket.terminate())
})
server.emit('connection', peer)
peer.resume()
