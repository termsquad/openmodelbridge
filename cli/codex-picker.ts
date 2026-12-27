// Lab only. Observe one private connection between the pinned TUI and its
// app-server. Neither HTTP inference nor an arbitrary settings file is input.
type Fields = Record<string, unknown>
type Control = (op: string, fields: Record<string, string>) => Promise<unknown>
type Id = string | number
type Pending = {
  model: string
  deadline: number
  request: Id
  effort?: Id
  waiting?: Id
  effective: boolean
  save?: Id
  saved: boolean
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Unverified Codex selection.')
}

function fields(value: unknown): Fields {
  check(value && typeof value === 'object' && !Array.isArray(value))
  return value as Fields
}

function requestId(id: unknown): Id {
  check(typeof id === 'string' || (typeof id === 'number' && Number.isSafeInteger(id)))
  return id
}

export class CodexPicker {
  private failed = false
  private start?: Id
  private list?: Id
  private thread = ''
  private current = ''
  private activeTurn?: string
  private catalogDeadline = 0
  private catalog = new Set<string>()
  private pending?: Pending

  constructor(private control: Control, private now = () => performance.now()) {}

  // The transport awaits this before forwarding each frame in either direction.
  async receive(side: 'client' | 'server', message: unknown) {
    check(!this.failed)
    try {
      const m = fields(message)
      const p = this.pending
      if (p) check(this.now() < p.deadline)
      if (side === 'client') await this.client(m)
      else await this.server(m)
      if (p?.effective && p.saved && p.waiting === undefined) {
        check(this.now() < p.deadline)
        await this.change('codex-selection', p.model)
        this.current = p.model
        this.pending = undefined
      }
    } catch (error) {
      this.failed = true
      throw error
    }
  }

  private change(op: string, model: string) {
    return this.control(op, {
      Session: this.thread, From: this.current, Model: model, Requested: model, Source: 'terminal',
    })
  }

  private async client({ id, method, params }: Fields) {
    const pending = this.pending
    check(method !== 'thread/resume' && method !== 'thread/fork' && method !== 'turn/settings/update')
    if (method === 'thread/start') {
      const p = fields(params)
      if (p.ephemeral === true) return
      check(!this.thread && this.start === undefined && p.ephemeral === false)
      this.start = requestId(id)
    } else if (method === 'model/list' && this.thread && this.activeTurn === undefined) {
      check(!pending)
      this.catalog.clear()
      this.catalogDeadline = this.now() + 30000
      this.list = requestId(id)
    } else if (method === 'thread/settings/update' || method === 'turn/start') {
      const p = fields(params)
      if (p.threadId !== this.thread && method === 'turn/start') return
      check(this.thread && p.threadId === this.thread)
      const nested = p.collaborationMode == null ? null : fields(fields(p.collaborationMode).settings).model
      if (method === 'turn/start') {
        check(this.activeTurn === undefined)
        check(!pending && (p.model == null || p.model === this.current) && (nested == null || nested === this.current))
        this.activeTurn = ''
        this.catalog.clear()
        this.list = undefined
      } else if (pending) {
        // Codex synchronizes the effort in a second request without a model.
        check(p.model == null && nested === pending.model && pending.save === undefined)
        check(pending.waiting === undefined && pending.effort === undefined && id !== pending.request)
        pending.effort = pending.waiting = requestId(id)
      } else if (p.model != null && p.model !== this.current) {
        check(this.activeTurn === undefined && this.now() < this.catalogDeadline)
        check(typeof p.model === 'string' && nested === p.model && this.catalog.has(p.model))
        this.catalog.clear()
        const request = requestId(id)
        this.pending = {
          model: p.model, deadline: this.now() + 30000, request, waiting: request,
          effective: false, saved: false,
        }
        await this.change('codex-prepare', p.model)
      } else {
        check(nested == null || nested === this.current)
      }
    } else if (pending && method === 'config/batchWrite') {
      const p = fields(params)
      check(pending.save === undefined && pending.waiting === undefined && id !== pending.request && id !== pending.effort)
      check(p.filePath == null && Array.isArray(p.edits))
      const edits = p.edits.map(fields)
      check(edits.length === 2 && edits[0].keyPath === 'model' && edits[0].value === pending.model &&
        edits[1].keyPath === 'model_reasoning_effort')
      pending.save = requestId(id)
    }
  }

  private async server({ method, id, params, result, error }: Fields) {
    const pending = this.pending
    if (method === 'turn/started' || method === 'turn/completed') {
      const p = fields(params)
      if (p.threadId !== this.thread) return
      const turn = fields(p.turn).id
      check(typeof turn === 'string' && turn && !pending)
      if (method === 'turn/started') {
        check(this.activeTurn === '')
        this.activeTurn = turn
      } else {
        check(this.activeTurn === turn)
        this.activeTurn = undefined
      }
      return
    }
    if (method === 'thread/settings/updated') {
      const p = fields(params)
      if (!pending && p.threadId !== this.thread) return
      const settings = fields(p.threadSettings)
      check(this.thread && p.threadId === this.thread && settings.modelProvider === 'omb')
      check(settings.model === (pending?.model ?? this.current))
      if (pending) pending.effective = true
      return
    }
    if (method != null || id == null) return
    if (id === this.start) {
      const r = fields(result)
      const t = fields(r.thread)
      check(!error && r.modelProvider === 'omb' && r.model === 'gpt-5.4' && t.ephemeral === false &&
        typeof t.id === 'string' && t.id)
      this.start = undefined
      this.thread = t.id
      this.current = r.model
      await this.control('codex-start', { Source: 'startup', Model: this.current, Session: this.thread })
    } else if (id === this.list) {
      this.list = undefined
      const rows = fields(result).data
      check(!error && Array.isArray(rows))
      for (const row of rows.map(fields)) {
        if (!row.hidden && typeof row.model === 'string') this.catalog.add(row.model)
      }
    } else if (pending && (id === pending.request || id === pending.effort)) {
      check(pending.waiting === id && !error && result != null)
      pending.waiting = undefined
    } else if (pending && id === pending.save) {
      const r = fields(result)
      check(!error && !pending.saved && r.status === 'ok' && r.overriddenMetadata == null)
      pending.saved = true
    }
  }
}
