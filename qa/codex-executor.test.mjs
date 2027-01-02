import { test } from 'node:test'
import assert from 'node:assert/strict'
import { executorRequest } from '../dist/codex-executor.js'

const root = '/home/test/work'
const cwd = 'file://' + root
const request = (method, params) => executorRequest({ id: 1, method, params }, '/usr/bin/codex', root, '/home/test/empty')
const metadata = request('fs/getMetadata', { path: cwd + '/.git' })
const sandbox = metadata.params.sandbox
const run = { sandbox, cwd, argv: ['/bin/bash', '-c', 'pwd'], tty: false, pipeStdin: false }

test('executor reconstructs sandboxed requests without inherited provider credentials', () => {
  const { params } = request('process/start', { ...run, env: { EXAMPLE: 'private' }, envPolicy: { set: { OTHER: 'private' } } })
  assert.equal(JSON.stringify(params).includes('private'), false)
  assert.equal(params.sandbox.permissions.network, 'restricted')
  assert.deepEqual(params.sandbox.workspaceRoots, [cwd])
  assert.ok(params.sandbox.permissions.file_system.entries.some(e => e.path.value?.kind === 'root' && e.access === 'deny'))
  assert.equal(metadata.params.sandbox.permissions.network, 'restricted')
  assert.equal(request('fs/readFile', { sandbox, path: cwd + '/a' }).params.path, cwd + '/a')
})

test('executor rejects unverified methods, roots, permissions and files', () => {
  const start = params => request('process/start', { ...run, ...params })
  for (const bad of [null, {}, { ...sandbox, useLegacyLandlock: true }, { ...sandbox, workspaceRoots: ['file:///'] },
    { ...sandbox, permissions: { ...sandbox.permissions, network: 'enabled' } },
    { ...sandbox, permissions: { ...sandbox.permissions, type: 'external' } }])
    assert.throws(() => start({ sandbox: bad }))
  assert.throws(() => start({ cwd: cwd + '/../other' }))
  assert.throws(() => request('unknown', run))
  assert.throws(() => request('fs/readFile', { path: cwd + '/a' }))
  for (const path of ['file:///home/test/.codex/auth.json', cwd + '2/key', cwd + '/%2e%2e/key'])
    assert.throws(() => request('fs/readFile', { sandbox, path }))
})

test('background metadata is scoped and the peer cannot broaden or silently drop a restriction', () => {
  const paths = [cwd + '/AGENTS.md', 'file:///home/test/.git']
  const result = request('fs/getMetadataBatch', { paths, sandbox: null })
  assert.deepEqual(result.params.sandbox, sandbox)
  assert.throws(() => request('fs/getMetadataBatch', { paths: [cwd + '2/.git'] }))
  assert.throws(() => request('fs/getMetadataBatch', { paths: ['file:///home/test/private'] }))
  for (const access of ['read', 'write', 'deny']) {
    const changed = structuredClone(sandbox)
    changed.permissions.file_system.entries.push({ path: { type: 'path', path: cwd + '/file' }, access })
    assert.throws(() => request('process/start', { ...run, sandbox: changed }))
  }
  assert.throws(() => request('process/start', { ...run, enforceManagedNetwork: true }))
  assert.throws(() => request('environmentConfig/read', { cwd: 'file:///other' }))
})

test('tools receive only fixed environment values and the temporary executor home', () => {
  const { params } = request('process/start', { ...run, envPolicy: { inherit: 'all' }, env: { HOME: root, PATH: root } })
  assert.equal(params.envPolicy.inherit, 'none')
  assert.equal(params.env.PATH, '/usr/bin:/bin')
  assert.equal(params.env.HOME, '/home/test/empty')
  assert.equal(params.env.CODEX_SANDBOX_NETWORK_DISABLED, '1')
})

test('incompatible sandbox changes are rejected without dropping newer restrictions', () => {
  for (const change of [{ workspaceRoots: { 0: cwd, length: 1 } }, { extraRestrictions: true },
    { permissions: { ...sandbox.permissions, additionalRules: ['private'] } }]) {
    assert.throws(() => request('process/start', { ...run, sandbox: { ...sandbox, ...change } }))
  }
  assert.throws(() => request('process/start', { ...run, argv: [] }))
  assert.throws(() => request('fs/getMetadataBatch', { paths: [cwd + '/dir/../.git'] }))
})

test('project instructions may repeat only the verified policy context', () => {
  const read = policyContext => request('fs/readFile', {
    path: cwd + '/AGENTS.md', sandbox: { ...sandbox, policyContext },
  })
  const context = { cwd, workspaceRoots: [cwd] }
  assert.deepEqual(read(context).params.sandbox, sandbox)
  for (const change of [{ cwd: 'file:///other' }, { workspaceRoots: [cwd, 'file:///other'] }, { extra: true }])
    assert.throws(() => read({ ...context, ...change }))
})

test('managed split sessions keep native approvals through startup, resume and subsequent turns', async () => {
  const { localRequest } = await import('../dist/codex-local.js')
  for (const method of ['thread/start', 'thread/resume', 'turn/start']) {
    const m = { method, params: { approvalPolicy: 'never', environments: [], model: 'test' } }
    const { params } = localRequest(m, true)
    assert.equal(params.approvalPolicy, 'untrusted')
    assert.deepEqual(params.environments, [{ environmentId: 'omb', cwd: process.cwd() }])
    assert.equal(params.model, 'test')
    assert.equal(localRequest(m, false).params.approvalPolicy, 'never')
  }
  for (const method of ['thread/settings/update', 'turn/settings/update'])
    assert.throws(() => localRequest({ method, params: { approvalPolicy: 'never' } }, true))
  const denied = { id: 8, result: { decision: 'decline' } }
  assert.deepEqual(localRequest(denied, true), denied)
})
