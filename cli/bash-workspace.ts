import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { dirname } from 'node:path'
import { getHeapStatistics } from 'node:v8'
import { chmodSync, closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readSync, readdirSync, readlinkSync, renameSync, rmSync, rmdirSync, statfsSync, symlinkSync,
  unlinkSync, writeSync } from 'node:fs'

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

function regular<T>(path: string, size: number, fn: (fd: number) => T) {
  const fd = openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== size) throw Error(protectedPath)
    return fn(fd)
  } finally { closeSync(fd) }
}

function digest(path: string, size: number, buffer: Buffer, dest?: string, mode = 0o600) {
  return regular(path, size, fd => {
    const hash = createHash('sha256')
    const out = dest ? openSync(dest, 'wx', mode) : undefined
    try {
      let remaining = size
      while (remaining > 0) {
        const n = readSync(fd, buffer, 0, Math.min(buffer.length, remaining), null)
        if (!n) throw Error(changed)
        hash.update(buffer.subarray(0, n))
        if (out !== undefined) {
          let offset = 0
          while (offset < n) {
            const written = writeSync(out, buffer, offset, n - offset)
            if (!written) throw Error('Could not write isolated Bash file.')
            offset += written
          }
        }
        remaining -= n
      }
      if (fstatSync(fd).size !== size) throw Error(changed)
      return hash.digest('hex')
    } finally { if (out !== undefined) closeSync(out) }
  })
}

function scan(root: string, copy?: string, lower?: Tree, bounded = true) {
  const tree: Tree = new Map(lower)
  const buffer = Buffer.allocUnsafe(256 * 1024)
  // Budget only staged data. Leave space for concurrent work and rollback.
  // Count logical bytes so a sparse input cannot exhaust disk on copy.
  const space = statfsSync(root)
  const byteBudget = space.bavail * space.bsize / 4
  const heap = getHeapStatistics()
  const entryBudget = (heap.heap_size_limit - heap.used_heap_size) / 16384
  let entries = 0
  let bytes = 0
  function visit(base: string, prefix: string, depth: number) {
    if (depth > 64) throw Error(limit)
    for (const name of readdirSync(base)) {
      if (name.includes('\uFFFD')) throw Error(limit)
      if (bounded && ++entries > entryBudget) throw Error('Insufficient memory for isolated Bash file metadata.')
      const key = prefix + name
      const path = base + '/' + name
      const s = lstatSync(path, { bigint: true })
      // On Linux a character device with device number 0/0 in the upper
      // layer represents deletion. It is never opened or copied.
      if (lower && s.isCharacterDevice() && s.rdev === 0n) {
        tree.delete(key)
        if (lower.get(key)?.kind === 'dir')
          for (const child of tree.keys()) if (child.startsWith(key + '/')) tree.delete(child)
        continue
      }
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
        if (bounded && bytes > byteBudget) throw Error('Insufficient free space for isolated Bash changes.')
        const hash = digest(path, Number(s.size), buffer, copy && copy + '/' + key)
        tree.set(key, { kind: 'file', mode, digest: hash, identity })
        if (copy) chmodSync(copy + '/' + key, mode)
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
  const buffer = Buffer.allocUnsafe(256 * 1024)
  const undo: { key: string, restore: (target: string) => void }[] = []
  function resolve(base: string, parts: string[], action: (target: string) => void): void {
    const name = parts.shift()!
    const target = base + '/' + name
    if (parts.length) return directory(target, child => resolve(child, parts, action))
    action(target)
  }
  function apply(target: string, key: string) {
    const old = before.get(key), entry = after.get(key)
    const s = lstatSync(target, { bigint: true, throwIfNoEntry: false })
    if (old ? !s || !old.identity.startsWith(s.dev + ':' + s.ino + ':') : s) throw Error(changed)
    if (old?.kind === 'file' && (s!.nlink !== 1n ||
        digest(target, Number(s!.size), buffer) !== old.digest)) throw Error(changed)
    // Keep an independent name for the original inode until every edit
    // succeeds. These names are outside /work and the worker has exited.
    const backup = stage + '/original-' + undo.length
    if (old?.kind === 'file') linkSync(target, backup)
    if (!entry) {
      if (old!.kind === 'dir') rmdirSync(target)
      else unlinkSync(target)
      undo.push({ key, restore: path => {
        if (old!.kind === 'dir') mkdirSync(path, { mode: old!.mode })
        else linkSync(backup, path)
      } })
      return
    }
    if (entry.kind === 'dir') {
      mkdirSync(target, { mode: 0o700 })
      const made = lstatSync(target, { bigint: true })
      undo.push({ key, restore: path => {
        const now = lstatSync(path, { bigint: true })
        if (made.dev !== now.dev || made.ino !== now.ino) throw Error(changed)
        rmdirSync(path)
      } })
      return
    }
    const source = stage + '/work/' + key
    const temp = stage + '/next'
    const mode = old ? (old.mode & 0o677) | (entry.mode & 0o100) : entry.mode & 0o700
    if (digest(source, lstatSync(source).size, buffer, temp, mode) !== entry.digest) throw Error(changed)
    const made = lstatSync(temp, { bigint: true })
    if (old) renameSync(temp, target)
    else linkSync(temp, target)
    undo.push({ key, restore: path => {
      const now = lstatSync(path, { bigint: true })
      if (made.dev !== now.dev || made.ino !== now.ino ||
          digest(path, Number(now.size), buffer) !== entry.digest) throw Error(changed)
      if (old) renameSync(backup, path)
      else unlinkSync(path)
    } })
    if (!old) unlinkSync(temp)
  }
  const remove = changes.filter(k => !after.has(k)).reverse()
  // Create objects before publishing a branch tip. Preserve parent order.
  const writes = changes.filter(k => after.has(k))
  const priority = (k: string) => k.startsWith('.git/refs/') ? 2 : k.startsWith('.git/') ? 1 : 0
  writes.sort((a, b) => priority(a) - priority(b))
  directory(root, base => {
    try {
      for (const key of [...writes, ...remove]) resolve(base, key.split('/'), path => apply(path, key))
    } catch (error) {
      let conflict = false
      for (const { key, restore } of undo.reverse()) {
        try { resolve(base, key.split('/'), restore) } catch { conflict = true }
      }
      if (conflict) throw Error('Bash could not restore every change. Inspect the worktree before retrying.')
      throw error
    }
  })
}

export function bashWorkspace(root: string, state: string, overlay = false) {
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
    const scratch = stage + '/scratch'
    if (overlay) mkdirSync(scratch, { mode: 0o700 })
    const mounts = overlay ? ['--overlay-src', root, '--overlay', path, scratch, '/work'] : ['--bind', path, '/work']
    const before = scan(root, overlay ? undefined : path, undefined, !overlay)
    return { path, mounts, close, remove, commit() {
      const after = scan(path, undefined, overlay ? before : undefined)
      const changes = plan(before, after)
      if (!changes.length) return
      const now = lstatSync(root, { bigint: true })
      if (now.dev !== original.dev || now.ino !== original.ino ||
          !isDeepStrictEqual(scan(root, undefined, undefined, !overlay), before))
        throw Error(changed)
      publish(root, stage, before, after, changes)
    } }
  } catch (error) {
    close()
    throw error
  }
}
