import { readFileSync, writeFileSync, renameSync } from 'node:fs'

import { request } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { Socket } from 'node:net'

import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import type { Settings, Snapshot } from './config.js'

import { dir, startGateway } from './platform.js'
export { guard, dir, settings, cli, node, run } from './platform.js'
export function json(file: string) {
  return JSON.parse(readFileSync(file, 'utf8'))
}
export function write(file: string, data: unknown) {
  const temp = file + '.' + randomUUID()
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  renameSync(temp, file)
}
// The native client owns both sides of the TLS handshake. Node only
// receives a private socket carrying public control or inference metadata.
export function protectedConnection(role: 'client' | 'control'): Socket {
  const helper = spawn(dir + '/dist/protected', [role], {
    cwd: dir, env: { PATH: '/usr/bin:/bin', LANG: 'C' },
    stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
  })
  const stream = helper.stdio[3] as Socket
  helper.on('error', () => stream.destroy())
  helper.on('exit', code => { if (code) stream.destroy() })
  stream.on('close', () => helper.kill())
  return stream
}

export function control<T = Snapshot>(Op: string, extra: Settings = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    if (spawnSync(dir + '/dist/protected', ['check'], { stdio: 'ignore' }).status !== 0) {
      const local = spawnSync(dir + '/dist/gateway', [dir, '--maintenance'], {
        input: JSON.stringify({ Op, ...extra }), encoding: 'utf8', timeout: 60000,
      })
      if (local.status !== 0) return reject(Error('Protected memory unavailable.'))
      return resolve(JSON.parse(local.stdout))
    }
    const req = request(
      {
        host: '127.0.0.1',
        port: 19003,
        path: '/control',
        method: 'POST',
        createConnection: () => protectedConnection('control'),
        headers: { Connection: 'close' },
        // Each configured provider has a bounded discovery request.
        timeout: Op === 'speed' ? 250 : Op === 'upgrade' ? 60000 : Op === 'catalog' ? 180000 : 18000,
      },
      (res) => {
        let text = ''
        res.on('data', (chunk) => (text += chunk))
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(Error('Request refused by the gateway.'))
          try {
            resolve(JSON.parse(text))
          } catch {
            reject(Error('Invalid gateway reply.'))
          }
        })
      },
    )
    req.on('timeout', () => req.destroy())
    req.on('error', () => reject(Error('Gateway unavailable.')))
    req.end(JSON.stringify({ Op, ...extra }))
  })
}
export async function ensure() {
  try {
    return await control('status')
  } catch {}
  const meta = json(dir + '/install.json')
  startGateway(meta.service)
  for (let n = 0; n < 40; n++) {
    await wait(75)
    try {
      return await control('status')
    } catch {}
  }
  throw Error('Cannot start the local gateway.')
}
