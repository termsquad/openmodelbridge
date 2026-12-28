import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { localToolDefinitions, maxItems, toolItem } from './codex-history.js'
import { basename, dirname } from 'node:path'
import { approvedRollout } from './codex-linux.js'
import { dir, lockFile } from './platform.js'
import { json, write } from './runtime.js'
import type { Settings } from './config.js'

type Receipt = { count: number, digest: string }
type Companion = { profile: string, thread: string, model: string, prefix: number }
type Saved = Receipt & { id: string, model: string, workspace: string, external?: Companion }

function valid(id: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw Error()
  return id
}

const scope = () => createHash('sha256').update(process.cwd()).digest('hex')
const last = () => dir + '/codex-last-' + scope() + '.json'
const record = (id: string) => dir + '/codex-' + valid(id) + '.json'

function load(file: string) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!() || stat.mode & 0o077 ||
      stat.size > 4096 || realpathSync(file) !== file) throw Error()
  return json(file)
}

export function resumeRecord(request: string): Saved {
  const id = valid(request === '--last' ? load(last()).id : request)
  const data = load(record(id))
  if (data.id !== id || data.workspace !== scope() || !Number.isSafeInteger(data.count) ||
      data.count < 2 || data.count > maxItems || !/^[0-9a-f]{64}$/.test(data.digest) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,139}$/.test(data.model)) throw Error()
  const x = data.external
  if (x && (!/^session-[a-zA-Z0-9]{6}$/.test(x.profile) || !valid(x.thread) ||
      !Number.isSafeInteger(x.prefix) || x.prefix < 2 || x.prefix >= data.count ||
      !/^omb\/(ci|cc|rp|fw)\/[a-zA-Z0-9._:/-]{1,140}$/.test(x.model))) throw Error()
  return data
}

function* rollout(file: string) {
  const fd = openSync(file, 'r')
  try {
    const { size } = fstatSync(fd)
    if (size > 64 * 1024 * 1024) throw Error()
    const buf = Buffer.alloc(65536)
    const decoder = new StringDecoder('utf8')
    let tail = ''
    for (let pos = 0; pos < size;) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos)
      if (!n) throw Error()
      pos += n
      const lines = (tail + decoder.write(buf.subarray(0, n))).split('\n')
      tail = lines.pop()!
      if (tail.length > 4 * 1024 * 1024) throw Error()
      yield* lines
    }
    if (fstatSync(fd).size !== size) throw Error()
    yield tail + decoder.end()
  } finally { closeSync(fd) }
}

// Read only the selected, CLI-owned rollout. Rebuild the same allowlisted
// projection used at handoff. No projected item can leave before verification.
export function projectHistory(lines: string | Iterable<string>, count: number) {
  const items: Settings[] = []
  let turn: string | undefined
  let prompt: string | undefined
  for (const line of typeof lines === 'string' ? lines.split('\n') : lines) {
    if (!line) continue
    if (items.length > maxItems) throw Error()
    const { type, payload: v } = JSON.parse(line)
    if (type === 'compacted') throw Error()
    if (type === 'event_msg') {
      if (v.type === 'task_started') {
        if (turn || !v.turn_id) throw Error()
        turn = v.turn_id
      } else if (v.type === 'task_complete') {
        if (!turn || turn !== v.turn_id || prompt !== undefined) throw Error()
        turn = undefined
      }
      continue
    }
    if (type !== 'response_item' || v.type === 'reasoning' || localToolDefinitions(v)) continue
    // The pinned CLI prepends workspace context as a user-role message.
    // Only the final prompt before the first response can match our digest.
    if (turn && v.type === 'message' && v.role === 'user') {
      if (v.content.length !== 1 || v.content[0].type !== 'input_text' || typeof v.content[0].text !== 'string') throw Error()
      prompt = v.content[0].text
      continue
    }
    if (prompt !== undefined && !(v.type === 'message' && (v.role === 'developer' || v.role === 'system'))) {
      items.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] })
      prompt = undefined
    }
    if (v.type === 'message') {
      if (v.role === 'developer' || v.role === 'system') continue
      if (v.role !== 'user' && v.role !== 'assistant') throw Error()
      const kind = v.role === 'user' ? 'input_text' : 'output_text'
      if (v.content.length !== 1 || v.content[0].type !== kind || typeof v.content[0].text !== 'string') throw Error()
      items.push({ type: 'message', role: v.role, content: [{ type: kind, text: v.content[0].text }] })
    } else items.push(toolItem(v))
  }
  if (turn || items.length > maxItems) throw Error()
  // An external profile may already contain the native prefix.
  return items.slice(-count)
}

export class CodexCheckpoint {
  private id = ''
  private native?: { model: string, count: number }
  readonly resume?: Saved

  constructor(private nativeHome: string, request?: string) {
    if (request) this.native = this.resume = resumeRecord(request)
  }

  bind(id: string) {
    if (this.id || (this.resume && this.resume.id !== id)) throw Error()
    this.id = valid(id)
    // The launcher already holds the thread lock during a resume and its consent prompt.
    if (!this.resume) lockFile(`codex-${this.id}`)
  }

  invalidate() {
    write(record(this.id), { id: this.id })
    write(last(), { id: this.id })
  }

  save(receipt: Receipt, model: string) {
    this.native = { count: receipt.count, model }
    write(record(this.id), { ...receipt, model, workspace: scope(), id: this.id })
    write(last(), { id: this.id })
  }

  saveExternal(receipt: Receipt, model: string, thread: string) {
    if (!this.native || !this.native.count) return
    const external = { model, thread, profile: basename(process.env.CODEX_HOME!), prefix: this.native.count }
    write(record(this.id), { ...receipt, model: this.native.model, workspace: scope(), id: this.id, external })
    write(last(), { id: this.id })
  }

  read() {
    if (!this.resume) throw Error()
    const read = (profile: string, id: string, count: number) => {
      const root = profile + '/sessions'
      const file = root + '/' + approvedRollout(root, id)
      return projectHistory(rollout(file), count)
    }
    const x = this.resume.external
    const native = read(this.nativeHome, this.id, x?.prefix ?? this.resume.count)
    if (!x) return native
    // Codex can insert fresh workspace instructions after an injection.
    // Only the unseen tail is needed. Verify the whole sequence in restore().
    const tail = read(dirname(this.nativeHome) + '/terminal/' + x.profile, x.thread, this.resume.count - x.prefix)
    return [...native, ...tail]
  }
}
