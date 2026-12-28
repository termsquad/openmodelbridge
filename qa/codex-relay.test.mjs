import test from 'node:test'
import assert from 'node:assert/strict'
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { approvedRollout } from '../dist/codex-linux.js'
import { codexRequestAllowed } from '../dist/codex-relay.js'

test('only an unambiguous regular approved rollout can cross the namespace', t => {
  const root = mkdtempSync(tmpdir() + '/omb-rollouts-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const id = '00000000-0000-0000-0000-000000000001'
  const file = '2026/12/27/rollout-2026-12-27T00-00-01-' + id + '.jsonl'
  mkdirSync(root + '/2026/12/27', { recursive: true })
  for (const bad of [id, '*', '../' + id, id + '/file']) assert.throws(() => approvedRollout(root, bad))
  writeFileSync(root + '/' + file, '')
  assert.equal(approvedRollout(root, id), file)
  const other = root + '/' + file.replace('00-01-', '00-02-')
  writeFileSync(other, '')
  assert.throws(() => approvedRollout(root, id))
  rmSync(other)
  linkSync(root + '/' + file, root + '/other')
  assert.throws(() => approvedRollout(root, id))
  rmSync(root + '/' + file)
  symlinkSync(root + '/other', root + '/' + file)
  assert.throws(() => approvedRollout(root, id))
})

test('private Responses transport only admits the current thread and refuses account headers', () => {
  const request = { method: 'POST', url: '/v1/responses', headersDistinct: {
    host: ['127.0.0.1:19011'], 'content-type': ['application/json'], 'thread-id': ['one'],
  } }
  assert.ok(codexRequestAllowed(request, 'one'))
  for (const id of [undefined, '', 'two']) assert.ok(!codexRequestAllowed(request, id))
  for (const url of ['/control', '/v1/messages', '/v1/responses?', 'https://other.invalid/v1/responses'])
    assert.ok(!codexRequestAllowed({ ...request, url }, 'one'))
  assert.ok(!codexRequestAllowed({ ...request, method: 'GET' }, 'one'))
  for (const extra of [
    { host: ['other'] }, { 'thread-id': ['one', 'one'] }, { 'content-type': ['text/plain'] },
    ...['authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'chatgpt-account-id',
      'x-inference-authorization', 'content-encoding', 'upgrade', 'trailer'].map(name => ({ [name]: [''] })),
  ]) {
    assert.ok(!codexRequestAllowed({ ...request, headersDistinct: { ...request.headersDistinct, ...extra } }, 'one'))
  }
})
