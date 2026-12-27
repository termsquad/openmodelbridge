// Lab only. Observe one private connection between the pinned TUI and its
// app-server. Neither HTTP inference nor an arbitrary settings file is input.
import { randomUUID } from 'node:crypto'
import { codes, names } from './config.js'

const consentPrefix = 'omb-transfer-'
const allow = 'Share context'
const deny = 'Do not share'

type Fields = Record<string, unknown>
type Control = (op: string, fields: Record<string, string>) => Promise<unknown>
type Id = string | number
type ForkController = {
  nativeProvider: 'openai' | 'labnative'
  resume?: { id: string, parent: string }
  handoff: (thread: string, model: string) => Promise<void>
}
type Pending = {
  model: string
  deadline: number
  request: Id
  effort?: Id
  waiting?: Id
  effective: boolean
  save?: Id
  saved: boolean
  consent?: string
}

function destination(id: string) {
  if (id === 'gpt-5.4') return 'OpenAI (gpt-5.4)'
  const match = /^omb\/(ci|cc|rp|fw)\/([a-zA-Z0-9._:/-]{1,140})$/.exec(id)
  check(match)
  return names[codes.indexOf(match[1])] + ' (' + match[2] + ')'
}

function confirmation(id: string, threadId: string, from: string, to: string, fork: boolean) {
  return {
    id, method: 'mcpServer/elicitation/request',
    params: {
      threadId, turnId: null, serverName: 'OpenModelBridge', environmentId: null, mode: 'form', _meta: null,
      message: 'Switch from ' + destination(from) + ' to ' + destination(to) +
        '? ' + (fork ? 'Codex will continue in a new thread with this history. ' : '') +
        'Future turns may send earlier messages, instructions, files and tool results to the new provider. ' +
        'If you decline, use /model to reselect the previous model.',
      requestedSchema: {
        type: 'object', required: ['share'],
        properties: { share: { type: 'string', title: 'Share this conversation?', enum: [deny, allow], default: deny } },
      },
    },
  }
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
  private declined = false
  private activeTurn?: string
  private catalogDeadline = 0
  private catalog = new Set<string>()
  private pending?: Pending

  constructor(
    private control: Control,
    private now = () => performance.now(),
    private readonly initialModel = 'gpt-5.4',
    private readonly forks?: ForkController,
  ) {
    destination(initialModel)
    if (forks?.resume) check(forks.resume.id && forks.resume.parent && forks.resume.id !== forks.resume.parent)
  }

  private get provider() {
    return this.forks && this.initialModel === 'gpt-5.4' ? this.forks.nativeProvider : 'omb'
  }

  private crossesProvider(model: string) {
    return !!this.forks && (model === 'gpt-5.4') !== (this.provider !== 'omb')
  }

  // Private form replies are consumed locally. A local error replaces a
  // refused request, while a form follows the original server response.
  async receive(side: 'client' | 'server', message: unknown) {
    check(!this.failed)
    try {
      const m = fields(message)
      const p = this.pending
      if (typeof m.id === 'string' && m.id.startsWith(consentPrefix)) {
        check(side === 'client' && p?.consent === m.id && m.method == null && !m.error)
        const answer = fields(m.result)
        const accepted = this.now() < p.deadline && answer.action === 'accept' && answer.content != null &&
          fields(answer.content).share === allow
        if (accepted && this.forks && this.crossesProvider(p.model)) {
          // Retire this channel before the supervisor starts a new client.
          this.failed = true
          if (this.provider === 'omb')
            await this.control('codex-leave', { Source: 'terminal', Session: this.thread, From: this.current })
          await this.forks.handoff(this.thread, p.model)
          return false
        }
        await this.change(accepted ? 'codex-selection' : 'codex-cancel', p.model)
        if (accepted) this.current = p.model
        this.declined = !accepted
        this.pending = undefined
        return false
      }
      if (side === 'client' && m.method === 'turn/start' && this.declined && !p &&
        fields(m.params).threadId === this.thread) {
        return { id: requestId(m.id), error: {
          code: -32600, message: 'OpenModelBridge did not send this turn. Use /model to reselect ' +
            destination(this.current) + ' or choose another model.',
        } }
      }
      if (p && !p.consent) check(this.now() < p.deadline)
      if (side === 'client') await this.client(m)
      else await this.server(m)
      if (p?.effective && p.saved && p.waiting === undefined && !p.consent) {
        check(this.now() < p.deadline)
        p.consent = consentPrefix + randomUUID()
        return confirmation(p.consent, this.thread, this.current, p.model, this.crossesProvider(p.model))
      }
    } catch (error) {
      this.failed = true
      throw error
    }
  }

  private change(op: string, model: string) {
    if (this.crossesProvider(model)) return
    return this.control(op, {
      Session: this.thread, From: this.current, Model: model, Requested: model, Source: 'terminal',
    })
  }

  private async client({ id, method, params }: Fields) {
    const pending = this.pending
    check(method !== 'thread/fork' && method !== 'turn/settings/update')
    if (method === 'thread/resume') {
      const p = fields(params)
      const resume = this.forks?.resume
      check(resume && !this.thread && this.start === undefined && p.threadId === resume.id)
      check(p.path == null && p.history == null && (p.modelProvider == null || p.modelProvider === this.provider))
      this.start = requestId(id)
    } else if (method === 'thread/start') {
      const p = fields(params)
      if (p.ephemeral === true) return
      check(!this.forks?.resume && !this.thread && this.start === undefined && p.ephemeral === false)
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
        check(!this.declined && this.activeTurn === undefined)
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
        check(this.forks || this.initialModel === 'gpt-5.4' || p.model !== 'gpt-5.4')
        destination(p.model)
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
      check(this.thread && p.threadId === this.thread && settings.modelProvider === this.provider)
      check(settings.model === (pending?.model ?? this.current))
      if (pending) pending.effective = true
      else this.declined = false
      return
    }
    if (method != null || id == null) return
    if (id === this.start) {
      const r = fields(result)
      const t = fields(r.thread)
      check(!error && r.modelProvider === this.provider && r.model === this.initialModel && t.ephemeral === false &&
        typeof t.id === 'string' && t.id)
      if (this.forks) {
        const resume = this.forks.resume
        check(t.modelProvider === this.provider)
        check(resume ? t.id === resume.id && t.forkedFromId === resume.parent : t.forkedFromId == null)
      }
      this.start = undefined
      this.thread = t.id
      this.current = r.model
      if (this.provider === 'omb')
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
