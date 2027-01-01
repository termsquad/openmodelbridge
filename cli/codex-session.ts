import { createHash, randomUUID } from 'node:crypto'
import type { CodexCheckpoint } from './codex-resume.js'
import { fitsTurn, injectTurns, itemBytes, localToolDefinitions, maxHistory, maxItems, toolItem } from './codex-history.js'
import { confirmation, destination, nativeModels, sameExternalProvider } from './codex-picker.js'
import type { Settings } from './config.js'

type Side = 'native' | 'external'
type Id = string | number
type Wire = Settings
type Pending = {
  model: string
  side: Side
  expires: number
  ack: boolean
  effective: boolean
  form?: string
  prepared: boolean
}
type Send = (side: Side | 'client', message: Wire) => void
type Rpc = (side: Side, method: string, params: Wire) => Promise<Wire>
type Control = (op: string, fields: Record<string, string>) => Promise<unknown>

function check(value: unknown): asserts value {
  if (!value) throw Error('Unverified Codex event.')
}

// Retain only the unsent part of a conversation, never account metadata,
// reasoning or raw provider events. Unsafe history blocks a boundary crossing.
export class TextHandoff {
  private items: Wire[] = []
  private size = 0
  private turnBytes = 0
  private current?: { replied: boolean, pending: Map<string, { event: string, output: string, done: boolean }>,
    codeMode?: { id: string, text?: string } }
  private unsupported = false
  private calls = new Set<string>()
  private hash = createHash('sha256')
  private count = 0

  receipt() {
    check(this.ready)
    return { count: this.count, digest: this.hash.copy().digest('hex') }
  }

  restore(items: Wire[], expected: { count: number, digest: string }) {
    check(!this.count && items.length === expected.count)
    for (const item of items) {
      if (item.type === 'function_call' || item.type === 'custom_tool_call') this.calls.add(item.call_id)
      this.append(item)
    }
    check(this.receipt().digest === expected.digest)
  }

  get ready() { return !this.unsupported && !this.current }

  private append(item: Wire) {
    if (this.unsupported) return
    const bytes = itemBytes(item)
    if (item.role === 'user') this.turnBytes = 0
    this.turnBytes += bytes
    this.size += bytes
    this.hash.update(JSON.stringify(item))
    if (++this.count > maxItems || this.size > maxHistory || !fitsTurn(this.turnBytes)) this.unsupported = true
    else this.items.push(item)
  }

  start(input: Wire[]) {
    check(!this.current)
    this.current = { replied: false, pending: new Map() }
    if (!Array.isArray(input) || input.length !== 1 || input[0].type !== 'text' ||
        typeof input[0].text !== 'string' || !input[0].text) this.unsupported = true
    else this.append({ type: 'message', role: 'user', content: [{ type: 'input_text', text: input[0].text }] })
  }

  // The rendered command may differ from the actual function arguments.
  // Pair the original wire items with a successful execution on this turn.
  raw(item: Wire) {
    const turn = this.current
    check(turn)
    if (this.unsupported || item.type === 'message' || item.type === 'reasoning' || localToolDefinitions(item)) return
    try { item = toolItem(item) } catch { this.unsupported = true; return }
    const id = item.call_id
    const pending = turn.pending.get(id)
    if (item.name && !this.calls.has(id)) {
      if (turn.codeMode || (item.name === 'exec' && turn.pending.size)) {
        this.unsupported = true
        return
      }
      if (item.name === 'exec') turn.codeMode = { id }
      this.calls.add(id)
      turn.pending.set(id, { event: item.name === 'apply_patch' ? 'fileChange' : 'commandExecution',
        output: item.type + '_output', done: false })
      turn.replied = false
    } else if (pending?.done && item.type === pending.output) {
      if (turn.codeMode) {
        const text = turn.codeMode.text
        const output = item.output.trimEnd()
        if (!text || id !== turn.codeMode.id || (output !== text && !output.endsWith('\n' + text))) this.unsupported = true
        turn.codeMode = undefined
      }
      turn.pending.delete(id)
    } else this.unsupported = true
    this.append(item)
  }

  item(item: Wire) {
    const turn = this.current
    check(turn)
    if (this.unsupported || item.type === 'userMessage' || item.type === 'reasoning') return
    // Code Mode owns the outer call ID. The nested command has its own ID.
    // Only accept one success between the matching outer call and result.
    const nested = turn.codeMode
    const pending = turn.pending.get(nested?.id ?? item.id)
    if (pending && !pending.done && item.type === pending.event && item.status === 'completed' &&
        (item.type === 'fileChange' || item.exitCode === 0)) {
      if (nested) {
        if (typeof item.id !== 'string' || !item.id || this.calls.has(item.id) ||
            typeof item.aggregatedOutput !== 'string' || !item.aggregatedOutput.trim()) {
          this.unsupported = true
          return
        }
        this.calls.add(item.id)
        nested.text = item.aggregatedOutput.trimEnd()
      }
      pending.done = true
    } else if (item.type === 'agentMessage' && !turn.pending.size && typeof item.text === 'string' && item.text) {
      turn.replied = true
      this.append({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: item.text }] })
    } else this.unsupported = true
  }

  complete(status: string) {
    const turn = this.current
    check(turn)
    this.current = undefined
    if (status !== 'completed' || !turn.replied || turn.pending.size) this.unsupported = true
    if (this.unsupported) this.items = []
  }

  async deliver(send: (items: Wire[]) => Promise<unknown>) {
    check(this.ready)
    try { await injectTurns(this.items, send) }
    catch (error) { this.unsupported = true; throw error }
    this.items = []
  }
}

export class PairedSession {
  private ids = { native: '', external: '' }
  private current = ''
  private side: Side = 'native'
  private externalModel = ''
  private admitted = false
  private native = new Set<string>()
  private catalog = new Set<string>()
  private until = 0
  private pending?: Pending
  private declined = false
  private active?: { side: Side, id?: string }
  private requests = new Map<Id, { method: string, side: Side, selection?: Pending }>()
  private history = new TextHandoff()
  private failed = false

  constructor(private send: Send, private rpc: Rpc, private control: Control,
    private extra: Wire[], external: { thread: Wire, model: string, modelProvider: string },
    private now = () => performance.now(), private checkpoint?: CodexCheckpoint) {
    check(external.modelProvider === 'omb' && external.thread.id && external.thread.ephemeral === false)
    check(extra.some(r => !r.hidden && r.model === external.model))
    this.ids.external = external.thread.id
    this.externalModel = external.model
  }

  get externalThread() {
    return !this.failed && this.admitted && this.active?.side === 'external' &&
      !this.pending && !this.declined ? this.ids.external : undefined
  }

  get terminal() {
    return { thread: this.ids.native, model: this.current, idle: !this.failed && !this.active && !this.pending }
  }

  async close() {
    this.failed = true
    if (this.admitted) {
      this.admitted = false
      await this.control('codex-leave', { Source: 'terminal', Session: this.ids.external, From: this.externalModel })
    }
  }

  private change(op: string, p: Pending) {
    return this.control(op, { Source: 'terminal', Session: this.ids.external, From: this.externalModel,
      Model: p.model, Requested: p.model })
  }

  private async commit(p: Pending) {
    check(p === this.pending && p.ack && p.effective && this.now() < p.expires && !this.active)
    if (p.side === 'external') {
      if (!this.admitted) {
        await this.control('codex-start', { Source: 'startup', Session: this.ids.external,
          Conversation: this.ids.native, Model: p.model })
        this.admitted = true
      } else if (p.prepared) await this.change('codex-selection', p)
      this.externalModel = p.model
    }
    if (this.side !== p.side) {
      if (p.side === 'native') this.checkpoint?.invalidate()
      await this.history.deliver(items => this.rpc(p.side, 'thread/inject_items', { threadId: this.ids[p.side], items }))
      if (p.side === 'native') this.checkpoint?.save(this.history.receipt(), p.model)
    }
    this.current = p.model
    this.side = p.side
    this.pending = undefined
    this.declined = false
  }

  private crossesProvider(side: Side, model: string) {
    return this.side !== side || (side === 'external' && !sameExternalProvider(this.current, model))
  }

  private async confirm(p: Pending) {
    if (!p.effective || !p.ack || p.form) return
    const label = (id: string) => this.extra.find(x => x.model === id)?.displayName ?? destination(id, this.native)
    const from = label(this.current)
    const to = label(p.model)
    if (!this.crossesProvider(p.side, p.model)) return this.commit(p)
    p.form = 'omb-transfer-' + randomUUID()
    this.send('client', confirmation(p.form, this.ids.native, from, to, false))
  }

  private reject(id: Id, message: string) {
    this.send('client', { id, error: { code: -32600, message } })
  }

  async receive(source: Side | 'client', m: Wire) {
    check(!this.failed)
    try {
      if (source === 'client') await this.client(m)
      else await this.server(source, m)
    } catch (error) {
      this.failed = true
      throw error
    }
  }

  private async client(m: Wire) {
    const { method, id, params: a } = m
    let dest: Side = 'native'
    let selection: Pending | undefined
    const p = this.pending
    if (typeof id === 'string' && id.startsWith('omb-transfer-')) {
      check(p && p.form === id && !method && !m.error)
      if (this.now() < p.expires && m.result?.action === 'accept' && m.result.content?.share === 'Share context')
        return this.commit(p)
      if (p.prepared) await this.change('codex-cancel', p)
      this.declined = true
      this.pending = undefined
      return
    }
    if (!method) {
      // Responses to interactive tools belong only to the active server.
      check(this.active)
      this.send(this.active.side, m)
      return
    }
    if (method === 'thread/resume') {
      const resume = this.checkpoint?.resume
      check(resume && !this.ids.native && a.threadId === resume.id && !a.history && !a.path &&
        ![...this.requests.values()].some(r => r.method === method))
      m = { id, method, params: { threadId: resume.id, modelProvider: 'openai', model: resume.model,
        cwd: process.cwd(), excludeTurns: false } }
    } else if (method === 'thread/start') {
      if (a.ephemeral || this.ids.native || [...this.requests.values()].some(r => r.method === method))
        return this.reject(id, 'Use a new Codex terminal for a separate conversation.')
      check(!a.modelProvider || a.modelProvider === 'openai')
      check(!this.checkpoint?.resume)
      m = { ...m, params: { ...a, modelProvider: 'openai', allowProviderModelFallback: false, experimentalRawEvents: true } }
    } else if (method === 'model/list') {
      this.catalog.clear()
      this.until = 0
      // The TUI refreshes the selected provider after settings change.
      // Only the isolated companion knows "omb". Rebuild the combined view
      // from the native catalog and our verified companion rows as at startup.
      if (a?.modelProvider === 'omb')
        m = { ...m, params: { ...a, modelProvider: 'openai' } }
      else if (a?.modelProvider != null && a.modelProvider !== 'openai')
        return this.reject(id, 'Unknown Codex model provider.')
    } else if (method === 'thread/settings/update') {
      const nested = a.collaborationMode?.settings?.model
      const model = a.model ?? nested
      check(this.ids.native && a.threadId === this.ids.native && !this.active)
      if (model && model !== this.current && !p) {
        check(this.catalog.has(model) && a.model === model && nested === model && this.now() < this.until)
        dest = this.native.has(model) ? 'native' : 'external'
        destination(model, this.native)
        if (this.crossesProvider(dest, model) && !this.history.ready)
          return this.reject(id, 'An unsupported tool, attachment, incomplete turn or history limit prevents transfer. Start a new Codex conversation to change providers.')
        this.catalog.clear()
        const prepared = dest === 'external' && this.admitted && this.externalModel !== model
        selection = this.pending = { model, side: dest, ack: false, effective: false, prepared, expires: this.now() + 30000 }
        if (prepared) await this.change('codex-prepare', selection)
      } else {
        const expected = p?.model ?? this.current
        check((model == null || model === expected) && (nested == null || nested === expected))
        dest = p?.side ?? this.side
        if (this.declined && a.model === this.current && nested === this.current) this.declined = false
      }
      if (dest === 'external') {
        const selected = p?.model ?? selection?.model ?? this.current
        const row = this.extra.find(x => x.model === selected)
        const levels = row?.supportedReasoningEfforts ?? []
        const effort = levels.some((x: Wire) => x.reasoningEffort === a.effort || x.effort === a.effort)
          ? a.effort : row?.defaultReasoningEffort
        m = { ...m, params: { threadId: this.ids.external, model: selected, ...(effort ? { effort } : {}) } }
      }
    } else if (method === 'config/batchWrite') {
      // Model preferences are local to the disposable UI profile. Never
      // write a provider alias to the native account's configuration.
      if (!Array.isArray(a.edits) || a.filePath || a.edits.length !== 2 ||
          a.edits[0].keyPath !== 'model' || a.edits[0].value !== (p?.model ?? this.current) ||
          a.edits[1].keyPath !== 'model_reasoning_effort')
        return this.reject(id, 'This configuration change is unavailable in a mixed session.')
      dest = 'external'
    } else if (method === 'turn/start') {
      if (this.declined || p) return this.reject(id, 'Turn not sent. Use /model to select a provider and confirm sharing.')
      const nested = a.collaborationMode?.settings?.model
      check(this.current && !this.active && a.threadId === this.ids.native &&
        (!a.model || a.model === this.current) && (!nested || nested === this.current))
      dest = this.side
      if (dest === 'external') {
        if (!Array.isArray(a.input) || !a.input.length || a.input.some((i: Wire) => i.type !== 'text' || !i.text))
          return this.reject(id, 'External turns require text input.')
        m = { ...m, params: { threadId: this.ids.external, input: a.input.map((i: Wire) => ({ type: 'text', text: i.text })) } }
      }
      this.checkpoint?.invalidate()
      this.active = { side: dest }
      this.catalog.clear()
      this.history.start(a.input)
    } else if (method === 'turn/interrupt') {
      check(this.active && a.threadId === this.ids.native && a.turnId === this.active.id)
      dest = this.active.side
      m = { ...m, params: { ...a, threadId: this.ids[dest] } }
    } else if ((method.startsWith('turn/') || method.startsWith('thread/')) &&
      !['thread/read', 'thread/list', 'thread/loaded/list', 'thread/unsubscribe', 'thread/turns/list',
        'thread/items/list', 'thread/name/set'].includes(method)) {
      return this.reject(id, 'This action is unavailable in a mixed Codex session.')
    } else if (method === 'config/write' || method.startsWith('account/login') || method === 'account/logout') {
      return this.reject(id, 'Manage your account with codex login in a separate terminal.')
    }
    if (id != null) {
      check(!this.requests.has(id))
      this.requests.set(id, { method, side: dest, selection })
    }
    this.send(dest, m)
  }

  private async server(side: Side, m: Wire) {
    const { method, params: a, id, result: r } = m
    if (!method) {
      const req = this.requests.get(id)
      check(req && req.side === side)
      this.requests.delete(id)
      if (req.method === 'thread/start' || req.method === 'thread/resume') {
        check(!m.error && r.modelProvider === 'openai' && r.thread?.id && !r.thread.ephemeral &&
          r.thread.id !== this.ids.external && r.thread.modelProvider === 'openai' && typeof r.model === 'string')
        this.ids.native = r.thread.id
        this.current = r.model
        if (this.checkpoint) {
          this.checkpoint.bind(r.thread.id)
          if (req.method === 'thread/resume') {
            const resume = this.checkpoint.resume
            check(resume && this.current === resume.model && r.thread.cwd === process.cwd() && !r.thread.forkedFromId)
            const items = this.checkpoint.read()
            this.history.restore(items, resume)
            if (resume.external) {
              this.checkpoint.invalidate()
              await injectTurns(items.slice(resume.external.prefix), batch =>
                this.rpc('native', 'thread/inject_items', { threadId: r.thread.id, items: batch }))
              this.checkpoint.save(this.history.receipt(), this.current)
            }
          }
        }
      } else if (req.method === 'model/list') {
        if (m.error) return this.reject(id, 'Could not refresh the Codex model list.')
        const { models } = nativeModels(r)
        this.native = models
        if (!this.active && !this.pending) {
          this.catalog = new Set([...models, ...this.extra.map(x => x.model)])
          this.until = this.now() + 30000
        }
        m = { ...m, result: { ...r, data: [...r.data, ...this.extra] } }
      } else if (req.method === 'turn/start') {
        check(!m.error && this.active?.side === side && r.turn?.id)
        this.active.id = r.turn.id
      } else if (req.method === 'thread/settings/update') {
        check(!m.error && r)
        if (req.selection) {
          check(req.selection === this.pending)
          req.selection.ack = true
        }
      } else if (req.method === 'config/batchWrite') {
        check(!m.error && r.status === 'ok' && !r.overriddenMetadata)
      }
      this.send('client', m)
      if (req.selection) await this.confirm(req.selection)
      return
    }

    const p = this.pending
    if (method === 'rawResponse/completed') return
    if (method === 'rawResponseItem/completed') {
      if (a.item.type === 'message' || a.item.type === 'reasoning') return
      // inject_items echoes already verified history outside user turns.
      check(a.threadId === this.ids[side])
      if (!this.active) return
      check(this.active.side === side && this.active.id && a.turnId === this.active.id)
      this.history.raw(a.item)
      return
    }
    if (method === 'thread/settings/updated' && a.threadId === this.ids[side]) {
      const settings = a.threadSettings
      if (side !== (p?.side ?? this.side)) return
      check(settings.modelProvider === (side === 'native' ? 'openai' : 'omb') &&
        settings.model === (p?.model ?? this.current))
      if (p) p.effective = true
    } else if (method === 'turn/started' || method === 'turn/completed' || method === 'item/completed') {
      const active = this.active
      check(active && active.side === side && a.threadId === this.ids[side])
      if (method === 'turn/started') {
        check(a.turn.id && (!active.id || a.turn.id === active.id))
        active.id = a.turn.id
      } else if (method === 'item/completed') {
        check(active.id && a.turnId === active.id)
        this.history.item(a.item)
      } else {
        check(active.id && a.turn.id === active.id)
        this.history.complete(a.turn.status)
        if (this.history.ready && this.checkpoint) {
          if (side === 'native') this.checkpoint.save(this.history.receipt(), this.current)
          else this.checkpoint.saveExternal(this.history.receipt(), this.current, this.ids.external)
        }
        this.active = undefined
      }
    } else if (side === 'external' && (!this.active || this.active.side !== side ||
        !/^(item|turn|thread\/tokenUsage)\//.test(method))) return
    if (side === 'external') {
      check(a.threadId === this.ids.external)
      m = { ...m, params: { ...a, threadId: this.ids.native } }
    }
    this.send('client', m)
    if (p && method === 'thread/settings/updated') await this.confirm(p)
  }
}
