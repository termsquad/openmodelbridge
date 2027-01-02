// Runs inside the existing app-server namespace. The only route to the
// executor is an inherited pipe to the policy checker in the observer.
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

export function localAppServer(fd: number, binary: string, args: string[]) {
  const pipe = new Socket({ fd, readable: true, writable: true })
  const token = randomBytes(32).toString('hex')
  const id = randomUUID()
  const { WebSocketServer } = createRequire(import.meta.url)('./ws/index.js')
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false,
    maxPayload: 16 << 20, verifyClient: ({ req }: any) => req.headers.authorization === 'Bearer ' + token })
  const fail = () => process.exit(1)
  server.on('error', fail)
  pipe.on('error', fail).on('end', fail)
  server.once('connection', (ws: any) => {
    server.close()
    ws.on('error', fail)
    ws.on('message', (data: Buffer) => pipe.write(JSON.stringify(JSON.parse(data.toString())) + '\n'))
    createInterface({ input: pipe }).on('line', line => ws.send(line))
  })
  server.once('listening', () => {
    const execServerUrl = 'ws://127.0.0.1:' + server.address().port
    const app = spawn(binary, args, { stdio: ['pipe', 'pipe', 'inherit'] })
    app.on('error', fail)
    app.stdin.on('error', fail)
    app.once('close', code => process.exit(code ?? 1))
    let complete!: () => void
    const registered = new Promise<void>(resolve => { complete = resolve })
    const environmentId = 'omb'
    createInterface({ input: app.stdout }).on('line', line => {
      const message = JSON.parse(line)
      if (message.id !== id) return process.stdout.write(line + '\n')
      if (!message.result || message.error) fail()
      complete()
    })
    void (async () => {
      for await (const line of createInterface({ input: process.stdin })) {
        const m = JSON.parse(line)
        if (m.method === 'environment/add' || m.method === 'thread/environment/attach') fail()
        if (m.method === 'thread/start' || m.method === 'thread/resume' || m.method === 'turn/start')
          m.params = { ...m.params, environments: [{ environmentId, cwd: process.cwd() }] }
        app.stdin.write(JSON.stringify(m) + '\n')
        if (m.method === 'initialized') {
          app.stdin.write(JSON.stringify({ id, method: 'environment/add',
            params: { environmentId, execServerUrl, authBearerToken: token, connectTimeoutMs: 4000 } }) + '\n')
          const timer = setTimeout(fail, 7000)
          await registered
          clearTimeout(timer)
        }
      }
      app.stdin.end()
    })().catch(fail)
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  localAppServer(3, process.argv[2], process.argv.slice(3))
