import { existsSync, lstatSync, rmSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { dir, settings } from './platform.js'
import { json, write } from './runtime.js'

const meta = dir + '/install.json'
const journal = dir + '/transport-migration.json'
const oldFiles = ['service', 'client', 'control'].flatMap(name => [name + '.key', name + '.crt'])

// Migrate only the owned transport fields. The old files remain in place
// through candidate validation and are removed after the authenticated probe.
export function migrateTransport() {
  const installation = json(meta)
  if (!existsSync(journal)) {
    if (!existsSync(dir + '/service.key')) return
    for (const name of oldFiles) {
      const file = lstatSync(dir + '/' + name)
      if (!file.isFile() || file.uid !== process.getuid!() || file.nlink !== 1 || file.mode & 0o077) throw Error()
    }
    write(journal, { pending: true })
  }
  if (installation.original) {
    const current = json(settings)
    const old = {
      NODE_EXTRA_CA_CERTS: dir + '/service.crt',
      CLAUDE_CODE_CLIENT_CERT: dir + '/client.crt',
      CLAUDE_CODE_CLIENT_KEY: dir + '/client.key',
    }
    const next = { NODE_EXTRA_CA_CERTS: dir + '/identity/service.crt' }
    for (const env of [current.env, installation.installed.env]) {
      const actual = Object.fromEntries(Object.keys(old).filter(k => k in env).map(k => [k, env[k]]))
      if (!same(actual, old) && !same(actual, next)) throw Error('Transport settings changed.')
      delete env.CLAUDE_CODE_CLIENT_CERT
      delete env.CLAUDE_CODE_CLIENT_KEY
      Object.assign(env, next)
    }
    write(settings, current)
    write(meta, installation)
  }
  if (!existsSync(dir + '/identity/service.crt')) throw Error()
  for (const name of oldFiles) rmSync(dir + '/' + name, { force: true })
  rmSync(journal)
}
