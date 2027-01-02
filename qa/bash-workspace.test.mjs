import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { bashWorkspace } from '../dist/bash-workspace.js'

function project(t) {
  const base = mkdtempSync(tmpdir() + '/omb-write-')
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = base + '/project'
  const state = base + '/private'
  mkdirSync(root)
  mkdirSync(state)
  mkdirSync(root + '/src')
  writeFileSync(root + '/src/a', 'before')
  const start = () => {
    const work = bashWorkspace(root, state)
    t.after(() => work.close())
    return work
  }
  return { root, state, start }
}
const read = path => readFileSync(path, 'utf8')

test('Only a successful handoff persists ordinary project edits and build products', t => {
  const { root, state, start } = project(t)
  const failed = start()
  writeFileSync(failed.path + '/src/a', 'partial')
  failed.close()
  assert.equal(read(root + '/src/a'), 'before')
  const work = start()
  writeFileSync(work.path + '/src/a', 'edited')
  mkdirSync(work.path + '/dist')
  writeFileSync(work.path + '/dist/result', 'built')
  assert.equal(read(root + '/src/a'), 'before')
  assert.equal(existsSync(root + '/dist'), false)
  work.commit()
  work.close()
  assert.equal(read(root + '/src/a'), 'edited')
  assert.equal(read(root + '/dist/result'), 'built')
  assert.deepEqual(readdirSync(state), [])
})

test('Validate the entire batch before touching protected files, links or settings', t => {
  const { root, start } = project(t)
  for (const path of ['.claude/settings.json', 'src/.claude/hooks.js', '.git/config', '.git/hooks/a',
    '.codex/config.toml', '.mcp.json', 'src/.env', '.vscode/settings.json', '.gitmodules']) {
    const work = start()
    writeFileSync(work.path + '/src/a', 'discard')
    mkdirSync(work.path + '/' + path.split('/').slice(0, -1).join('/'), { recursive: true })
    writeFileSync(work.path + '/' + path, 'blocked')
    assert.throws(() => work.commit(), /protected/)
    assert.equal(read(root + '/src/a'), 'before')
    assert.equal(existsSync(root + '/' + path), false)
  }
  for (const create of [p => symlinkSync(root, p), (p, dir) => linkSync(dir + '/src/a', p)]) {
    const work = start()
    create(work.path + '/alias', work.path)
    assert.throws(() => work.commit())
    assert.equal(existsSync(root + '/alias'), false)
  }
})

test('Concurrent edits and directory replacement cancel writeback', t => {
  const { root, state, start } = project(t)
  const work = start()
  writeFileSync(work.path + '/src/a', 'new')
  writeFileSync(root + '/src/a', 'user edit')
  assert.throws(() => work.commit(), /changed/)
  assert.equal(read(root + '/src/a'), 'user edit')
  const next = start()
  writeFileSync(next.path + '/src/a', 'other')
  renameSync(root + '/src', root + '/old')
  symlinkSync(state, root + '/src')
  assert.throws(() => next.commit())
  assert.equal(existsSync(state + '/a'), false)
})

test('Git can stage and commit locally without replacing its configuration', t => {
  const { root, start } = project(t)
  const git = (cwd, ...args) => execFileSync('git', args,
    { cwd, env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent' }, encoding: 'utf8' }).trim()
  git(root, 'init', '-q', '-b', 'main')
  const config = read(root + '/.git/config')
  const work = start()
  git(work.path, 'add', 'src/a')
  git(work.path, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'sample')
  work.commit()
  assert.equal(git(root, 'show', 'HEAD:src/a'), 'before')
  assert.equal(read(root + '/.git/config'), config)
  const denied = start()
  chmodSync(denied.path + '/.git/config', 0o600)
  writeFileSync(denied.path + '/.git/config', 'changed')
  assert.throws(() => denied.commit(), /protected/)
  assert.equal(read(root + '/.git/config'), config)
})

test('A rename removes the original and a later command sees the saved bytes', t => {
  const { root, start } = project(t)
  const work = start()
  renameSync(work.path + '/src/a', work.path + '/renamed')
  rmSync(work.path + '/src', { recursive: true })
  work.commit()
  assert.equal(existsSync(root + '/src'), false)
  const next = start()
  assert.equal(read(next.path + '/renamed'), 'before')
})

test('Unchanged symlinks are opaque and replacing one cannot write through it', t => {
  const { root, state, start } = project(t)
  writeFileSync(state + '/outside', 'original')
  symlinkSync(state + '/outside', root + '/linked')
  const work = start()
  rmSync(work.path + '/linked')
  writeFileSync(work.path + '/linked', 'replacement')
  assert.throws(() => work.commit(), /protected/)
  assert.equal(read(state + '/outside'), 'original')
})

test('Read-only project files and restricted staging directories stay safe', t => {
  const { root, state, start } = project(t)
  chmodSync(root + '/src/a', 0o400)
  const work = start()
  chmodSync(work.path + '/src/a', 0o600)
  writeFileSync(work.path + '/src/a', 'discard')
  assert.throws(() => work.commit(), /protected/)
  assert.equal(read(root + '/src/a'), 'before')
  chmodSync(work.path + '/src', 0)
  work.close()
  assert.deepEqual(readdirSync(state), [])
})

test('An overlay keeps a large unchanged input out of the writable layer', t => {
  const { root, state } = project(t)
  writeFileSync(root + '/large', '')
  truncateSync(root + '/large', 257 * 1024 * 1024)
  const work = bashWorkspace(root, state, true)
  t.after(() => work.close())
  assert.deepEqual(readdirSync(work.path), [])
  writeFileSync(work.path + '/output', 'built')
  work.commit()
  assert.equal(read(root + '/output'), 'built')
  assert.equal(read(root + '/src/a'), 'before')
  assert.ok(existsSync(root + '/large'))
})

test('Large build output is streamed into the project with its final bytes intact', t => {
  const { root, state } = project(t)
  const work = bashWorkspace(root, state, true)
  t.after(() => work.close())
  const file = work.path + '/build'
  writeFileSync(file, 'head')
  truncateSync(file, 257 * 1024 * 1024)
  fs.appendFileSync(file, 'tail')
  work.commit()
  const fd = fs.openSync(root + '/build', 'r')
  try {
    const data = Buffer.alloc(4)
    assert.equal(fs.readSync(fd, data, 0, 4, 257 * 1024 * 1024), 4)
    assert.equal(data.toString(), 'tail')
  } finally { fs.closeSync(fd) }
})

test('A sparse output over the available space budget rejects the entire change set', t => {
  const { root, state } = project(t)
  const work = bashWorkspace(root, state, true)
  t.after(() => work.close())
  writeFileSync(work.path + '/small', 'discard')
  writeFileSync(work.path + '/sparse', '')
  truncateSync(work.path + '/sparse', 1024 * 1024)
  const mock = t.mock.method(fs, 'statfsSync', () => ({ bsize: 4096, bavail: 100 }))
  syncBuiltinESMExports()
  try { assert.throws(() => work.commit(), /Insufficient free space/) }
  finally { mock.mock.restore(); syncBuiltinESMExports() }
  assert.equal(existsSync(root + '/small'), false)
  assert.equal(existsSync(root + '/sparse'), false)
})

test('An overlay still rejects edits to a protected path and concurrent updates', t => {
  const { root, state } = project(t)
  const work = bashWorkspace(root, state, true)
  t.after(() => work.close())
  writeFileSync(work.path + '/output', 'discard')
  writeFileSync(work.path + '/.gitconfig', 'blocked')
  assert.throws(() => work.commit(), /protected/)
  assert.equal(existsSync(root + '/output'), false)
  rmSync(work.path + '/.gitconfig')
  writeFileSync(root + '/src/a', 'concurrent')
  assert.throws(() => work.commit(), /changed/)
  assert.equal(existsSync(root + '/output'), false)
})

test('A later filesystem failure rolls back earlier file replacements and creations', t => {
  const { root, start } = project(t)
  writeFileSync(root + '/src/b', 'second')
  const work = start()
  writeFileSync(work.path + '/created', 'discard')
  writeFileSync(work.path + '/src/a', 'changed')
  writeFileSync(work.path + '/src/b', 'failure')
  const rename = fs.renameSync
  let failed = false
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (!failed && to.endsWith('/b')) {
      failed = true
      throw Error('simulated I/O failure')
    }
    return rename(from, to)
  })
  syncBuiltinESMExports()
  try { assert.throws(() => work.commit(), /simulated I\/O failure/) }
  finally { mock.mock.restore(); syncBuiltinESMExports() }
  assert.equal(read(root + '/src/a'), 'before')
  assert.equal(read(root + '/src/b'), 'second')
  assert.equal(existsSync(root + '/created'), false)
})
