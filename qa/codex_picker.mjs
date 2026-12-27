// Guest only. The parent passes one connected, peer-checked Unix socket.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { WebSocketServer } from 'ws'
import { CodexPicker } from './codex-picker.js'
import { control } from './runtime.js'

const server = createServer()
const sockets = new WebSocketServer({ server, perMessageDeflate: false })
const peer = new Socket({ fd: Number(process.argv[2]), readable: true, writable: true })
sockets.once('connection', socket => {
  const proc = spawn(process.argv[3], ['app-server', '--stdio'], { stdio: ['pipe', 'pipe', 'ignore'] })
  const picker = new CodexPicker(async (op, fields) => {
    await control(op, fields)
    console.log('verified control', op)
  }, undefined, process.argv[4])
  let queue = Promise.resolve()
  function forward(side, line) {
    queue = queue.then(async () => {
      const message = JSON.parse(line)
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
