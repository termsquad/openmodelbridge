// The listener belongs to the external app-server's private network namespace.
// Only the observer holds the client identity and connects to the host gateway.
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import { request } from 'node:https'
import { Server } from 'node:net'
import { pipeline } from 'node:stream'
import { dir } from './platform.js'
import type { CodexPicker } from './codex-picker.js'

const blocked = ['authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'chatgpt-account-id',
  'x-inference-authorization', 'content-encoding', 'upgrade', 'trailer']

export function codexRequestAllowed(req: Pick<IncomingMessage, 'method' | 'url' | 'headersDistinct'>, thread?: string) {
  const h = req.headersDistinct
  return !!thread && /^[A-Za-z0-9-]{1,128}$/.test(thread) &&
    req.method === 'POST' && req.url === '/v1/responses' &&
    h.host?.length === 1 && h.host[0] === '127.0.0.1:19011' &&
    h['content-type']?.length === 1 && h['content-type'][0] === 'application/json' &&
    h['thread-id']?.length === 1 && h['thread-id'][0] === thread &&
    !blocked.some(name => Object.hasOwn(h, name))
}

export function relayCodex(listener: Server, picker: Pick<CodexPicker, 'externalThread'>) {
  const identity = {
    ca: readFileSync(dir + '/service.crt'),
    cert: readFileSync(dir + '/client.crt'),
    key: readFileSync(dir + '/client.key'),
  }
  const server = createServer({ headersTimeout: 5000, requestTimeout: 15000 }, (req, res) => {
    const reject = (status: number) => {
      if (res.headersSent) return res.destroy()
      res.writeHead(status, { Connection: 'close', 'X-Should-Retry': 'false' })
      res.end()
    }
    const thread = picker.externalThread
    if (!thread || !codexRequestAllowed(req, thread)) return reject(403)
    const upstream = request({
      ...identity, agent: false, host: '127.0.0.1', port: 19003, minVersion: 'TLSv1.3',
      method: 'POST', path: '/v1/responses', timeout: 600000,
      headers: { 'Content-Type': 'application/json', 'Thread-Id': thread,
        ...(req.headersDistinct['user-agent']?.length === 1 ? { 'User-Agent': req.headers['user-agent'] } : {}) },
    }, reply => {
      if (reply.statusCode !== 200 || reply.headers['content-type'] !== 'text/event-stream') {
        const delay = reply.headers['retry-after']
        if (delay && (reply.statusCode === 429 || reply.statusCode === 503))
          res.setHeader('Retry-After', delay)
        reply.destroy()
        return reject(reply.statusCode && reply.statusCode >= 400 ? reply.statusCode : 502)
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      pipeline(reply, res, () => upstream.destroy())
    })
    upstream.on('timeout', () => upstream.destroy())
    upstream.on('error', () => reject(502))
    res.on('close', () => upstream.destroy())
    req.on('error', () => upstream.destroy())
    req.pipe(upstream)
  })
  listener.on('connection', socket => server.emit('connection', socket))
  return () => {
    listener.close()
    server.closeAllConnections()
  }
}
