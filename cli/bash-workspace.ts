import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { dirname } from 'node:path'
import { chmodSync, closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, rmdirSync, symlinkSync,
  unlinkSync, writeFileSync } from 'node:fs'

const { O_RDONLY, O_NOFOLLOW, O_DIRECTORY, O_NONBLOCK } = constants
const changed = 'Project changed during Bash execution. Check the changes before retrying.'
const protectedPath = 'Bash changes include a protected path, link or unsupported file.'
const limit = 'Project exceeds the isolated Bash workspace limit.'
type Entry = { kind: 'file' | 'dir' | 'link', mode: number, digest: string, identity: string }
type Tree = Map<string, Entry>

// Resolve each component from a pinned directory. Never follow a project
// symlink with the observer's filesystem access, even during writeback.
function directory<T>(path: string, fn: (base: string) => T): T {
  const fd = openSync(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
  try { return fn('/proc/self/fd/' + fd) } finally { closeSync(fd) }
}

function read(path: string, size: number) {
  const fd = openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== size) throw Error(protectedPath)
    return readFileSync(fd)
  } finally { closeSync(fd) }
}

function scan(root: string, copy?: string) {
  const tree: Tree = new Map()
  let bytes = 0
  function visit(base: string, prefix: string, depth: number) {
    if (depth > 64) throw Error(limit)
    for (const name of readdirSync(base)) {
      if (tree.size >= 20000 || name.includes('\uFFFD')) throw Error(limit)
      const key = prefix + name
      const path = base + '/' + name
      const s = lstatSync(path, { bigint: true })
      const identity = [s.dev, s.ino, s.ctimeNs].join(':')
      const mode = Number(s.mode & 0o777n)
      if (s.uid !== BigInt(process.getuid!()) || (s.mode & 0o7000n)) throw Error(protectedPath)
      if (s.isDirectory()) {
        tree.set(key, { kind: 'dir', mode, digest: '', identity })
        if (copy) mkdirSync(copy + '/' + key, { mode: 0o700 })
        directory(path, child => visit(child, key + '/', depth + 1))
        if (copy) chmodSync(copy + '/' + key, mode)
      } else if (s.isSymbolicLink()) {
        const target = readlinkSync(path)
        tree.set(key, { kind: 'link', mode, digest: target, identity })
        if (copy) symlinkSync(target, copy + '/' + key)
      } else {
        if (!s.isFile() || s.nlink !== 1n) throw Error(protectedPath)
        bytes += Number(s.size)
        if (bytes > 256 * 1024 * 1024) throw Error(limit)
        const data = read(path, Number(s.size))
        const digest = createHash('sha256').update(data).digest('hex')
        tree.set(key, { kind: 'file', mode, digest, identity })
        if (copy) {
          writeFileSync(copy + '/' + key, data, { flag: 'wx', mode: 0o600 })
          chmodSync(copy + '/' + key, mode)
        }
      }
    }
  }
  directory(root, base => visit(base, '', 0))
  return tree
}

function allowed(key: string, before: Tree, after: Tree) {
  // Permit ordinary local staging and commits in an existing repository.
  // Never publish hooks, config, alternate object stores or a new .git.
  if (key.startsWith('.git/')) {
    if (before.get('.git')?.kind !== 'dir' || !after.has(key)) return false
    return /^\.git\/(?:index|COMMIT_EDITMSG|logs(?:\/HEAD)?|(?:logs\/)?refs(?:\/heads(?:\/[\w-]+)*)?)$/.test(key) ||
      (!before.has(key) && /^\.git\/objects\/[a-f0-9]{2}(?:\/[a-f0-9]{38})?$/.test(key))
  }
  return key === 'node_modules/.package-lock.json' || key.split('/').every(part => !part.startsWith('.'))
}

function plan(before: Tree, after: Tree) {
  const changes = []
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(key), b = after.get(key)
    if (a?.kind === b?.kind && a?.mode === b?.mode && a?.digest === b?.digest) continue
    const parent = before.get(dirname(key))
    if (!allowed(key, before, after) || a?.kind === 'link' || b?.kind === 'link' ||
        (a && !(a.mode & 0o200)) || (parent && !(parent.mode & 0o200)) ||
        (a && b && (a.kind !== b.kind || a.kind === 'dir'))) throw Error(protectedPath)
    changes.push(key)
  }
  return changes
}

// Copy only regular file bytes back. Keep the staging inode, ownership,
// extended attributes and any worker-created links out of the project.
function publish(root: string, stage: string, before: Tree, after: Tree, changes: string[]) {
  function apply(base: string, parts: string[], key: string): void {
    const name = parts.shift()!
    const target = base + '/' + name
    if (parts.length) return directory(target, child => apply(child, parts, key))
    const old = before.get(key), entry = after.get(key)
    const s = lstatSync(target, { bigint: true, throwIfNoEntry: false })
    if (old ? !s || !old.identity.startsWith(s.dev + ':' + s.ino + ':') : s) throw Error(changed)
    if (old?.kind === 'file' && (s!.nlink !== 1n ||
        createHash('sha256').update(read(target, Number(s!.size))).digest('hex') !== old.digest)) throw Error(changed)
    if (!entry) return old!.kind === 'dir' ? rmdirSync(target) : unlinkSync(target)
    if (entry.kind === 'dir') return void mkdirSync(target, { mode: 0o700 })
    const source = stage + '/work/' + key
    const temp = stage + '/next'
    const mode = old ? (old.mode & 0o677) | (entry.mode & 0o100) : entry.mode & 0o700
    writeFileSync(temp, read(source, lstatSync(source).size), { flag: 'wx', mode })
    if (old) renameSync(temp, target)
    else {
      linkSync(temp, target)
      unlinkSync(temp)
    }
  }
  const remove = changes.filter(k => !after.has(k)).reverse()
  // Create objects before publishing a branch tip. Preserve parent order.
  const writes = changes.filter(k => after.has(k))
  const priority = (k: string) => k.startsWith('.git/refs/') ? 2 : k.startsWith('.git/') ? 1 : 0
  writes.sort((a, b) => priority(a) - priority(b))
  directory(root, base => {
    for (const key of [...writes, ...remove]) apply(base, key.split('/'), key)
  })
}

export function bashWorkspace(root: string, state: string) {
  const stage = mkdtempSync(state + '/bash-')
  const path = stage + '/work'
  const remove = () => rmSync(stage, { recursive: true, force: true })
  // Only after the worker has exited. It may have left non-traversable
  // directories. Never change permissions on files or follow links.
  function restoreAccess(path: string) {
    chmodSync(path, 0o700)
    for (const entry of readdirSync(path, { withFileTypes: true }))
      if (entry.isDirectory()) restoreAccess(path + '/' + entry.name)
  }
  function close() {
    try { remove() } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EACCES') throw error
      restoreAccess(stage)
      remove()
    }
  }
  try {
    mkdirSync(path, { mode: 0o700 })
    const original = lstatSync(root, { bigint: true })
    if (original.dev !== lstatSync(stage, { bigint: true }).dev) throw Error('Bash workspace requires the same filesystem.')
    const before = scan(root, path)
    return { path, close, remove, commit() {
      const after = scan(path)
      const changes = plan(before, after)
      if (!changes.length) return
      const now = lstatSync(root, { bigint: true })
      if (now.dev !== original.dev || now.ino !== original.ino || !isDeepStrictEqual(scan(root), before))
        throw Error(changed)
      publish(root, stage, before, after, changes)
    } }
  } catch (error) {
    close()
    throw error
  }
}
