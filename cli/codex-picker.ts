// Observe one private connection between the pinned TUI and its
// app-server. Neither HTTP inference nor an arbitrary settings file is input.
import { randomUUID } from 'node:crypto'
import { codes, externalModel, names, providerEntries, regions, type Snapshot } from './config.js'

const consentPrefix = 'omb-transfer-'
const allow = 'Share context'
const deny = 'Do not share'

type Fields = Record<string, unknown>
type Control = (op: string, fields: Record<string, string>) => Promise<unknown>
type Id = string | number
type ForkController = {
  nativeProvider: 'openai' | 'labnative'
  // Captured by the supervisor before projecting any OMB rows.
  nativeCatalog: unknown
  resume?: { id: string, parent: string, ancestors?: readonly string[] }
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

export function nativeModels(result: unknown) {
  const { data, nextCursor } = fields(result)
  check(Array.isArray(data) && nextCursor == null)
  const models = new Set<string>()
  const seen = new Set<string>()
  let defaultModel: string | undefined
  for (const { id, model, hidden, isDefault } of data.map(fields)) {
    check(typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,139}$/.test(model))
    check(id === model && !seen.has(model) && typeof hidden === 'boolean' && typeof isDefault === 'boolean')
    seen.add(model)
    if (isDefault) {
      check(!hidden && !defaultModel)
      defaultModel = model
    }
    if (!hidden) models.add(model)
  }
  check(defaultModel)
  return { models, defaultModel }
}

export function sameExternalProvider(from: string, to: string) {
  return from.startsWith('omb/') && to.startsWith('omb/' + from.split('/')[1] + '/')
}

export function destination(id: string, native: ReadonlySet<string>, state?: Snapshot) {
  if (native.has(id)) return 'OpenAI (' + id + ')'
  const match = externalModel(id)
  check(match && match.id.length <= 180)
  const { code, slot } = match
  const name = names[slot] ?? 'Custom Provider'
  if (slot > 0 && slot <= codes.indexOf('fw')) return name + ' (' + match.id + ')'

  // A retired route shares its provider slot with the replacement. Only
  // an exact code match identifies the region, access type or instance.
  const entry = state && providerEntries(state).find(p => p.code === code)
  if (!entry || !state?.Providers[entry.slot].Models?.includes(match.id)) {
    const status = state ? 'Retired' : 'Retired or unavailable'
    return name + ' · ' + status + ' (' + code + ') · ' + match.id
  }
  const choices = regions[codes[entry.slot]]
  const access = choices?.[state.Providers[entry.slot].Variant ?? '']
  if (choices && !access) return entry.name + ' · Unknown access (' + code + ') · ' + match.id
  return [entry.name, access, match.id].filter(Boolean).join(' · ')
}

export async function transferLabels(control: Control, native: ReadonlySet<string>, from: string, to: string) {
  const routes = [from, to].map(externalModel)
  const dynamic = routes.some(route => route && (route.slot < 0 || route.slot > codes.indexOf('fw')))
  const state = dynamic ? await control('status', {}) as Snapshot : undefined
  return [destination(from, native, state), destination(to, native, state)]
}

export function confirmation(id: string, threadId: string, from: string, to: string, fork: boolean) {
  return {
    id, method: 'mcpServer/elicitation/request',
    params: {
      threadId, turnId: null, serverName: 'OpenModelBridge', environmentId: null, mode: 'form', _meta: null,
      message: 'Switch from ' + from + ' to ' + to +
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
  private incomplete = false
  private catalogDeadline = 0
  private catalog = new Set<string>()
  private pending?: Pending
  private readonly native: ReadonlySet<string>
  private readonly initialModel: string

  constructor(
    private control: Control,
    private now = () => performance.now(),
    initialModel?: string,
    private readonly forks?: ForkController,
  ) {
    // The original fixed-provider probe uses the gateway's single loopback mock.
    const snapshot = forks ? nativeModels(forks.nativeCatalog) : {
      models: new Set(['gpt-5.4']), defaultModel: 'gpt-5.4',
    }
    this.native = snapshot.models
    this.initialModel = initialModel ?? snapshot.defaultModel
    destination(this.initialModel, this.native)
    if (forks?.resume) {
      const { id, parent, ancestors = [] } = forks.resume
      const chain = [id, parent, ...ancestors]
      check(chain.every(item => typeof item === 'string' && item) && new Set(chain).size === chain.length)
    }
  }

  private get provider() {
    return this.forks && this.native.has(this.initialModel) ? this.forks.nativeProvider : 'omb'
  }

  get externalThread() {
    if (this.failed || this.declined || this.pending || this.activeTurn === undefined ||
        this.provider !== 'omb' || this.native.has(this.current)) return undefined
    return this.thread
  }

  get terminal() {
    return { thread: this.thread, model: this.current, idle: !this.failed && this.activeTurn === undefined && !this.pending }
  }

  get externalResume() {
    if (this.failed || this.thread || this.provider !== 'omb') return undefined
    return this.forks?.resume
  }

  private crossesProvider(model: string) {
    return !!this.forks && this.native.has(model) !== (this.provider !== 'omb')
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
          code: -32600, message: 'OpenModelBridge did not send this turn. Context sharing was declined or expired. ' +
            'Use /model to reselect ' + this.current + ' or choose another model.',
        } }
      }
      if (p && !p.consent) check(this.now() < p.deadline)
      if (side === 'client') {
        const refused = await this.client(m)
        if (refused) return refused
      } else await this.server(m)
      if (p?.effective && p.saved && p.waiting === undefined && !p.consent) {
        check(this.now() < p.deadline)
        if (this.provider !== 'omb' && this.native.has(p.model)) {
          this.current = p.model
          this.declined = false
          this.pending = undefined
          return
        }
        if (sameExternalProvider(this.current, p.model)) {
          await this.change('codex-selection', p.model)
          this.current = p.model
          this.declined = false
          this.pending = undefined
          return
        }
        p.consent = consentPrefix + randomUUID()
        const [from, to] = await transferLabels(this.control, this.native, this.current, p.model)
        return confirmation(p.consent, this.thread, from, to, this.crossesProvider(p.model))
      }
    } catch (error) {
      this.failed = true
      throw error
    }
  }

  private change(op: string, model: string) {
    if (this.provider !== 'omb' || this.crossesProvider(model)) return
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
        check(this.forks || this.native.has(this.initialModel) || !this.native.has(p.model))
        destination(p.model, this.native)
        if (this.incomplete && !(this.native.has(this.current) && this.native.has(p.model)) &&
            !sameExternalProvider(this.current, p.model)) {
          return { id: requestId(id), error: {
            code: -32600, message: 'An incomplete turn prevents transfer. Start a new Codex conversation to change providers.',
          } }
        }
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
        this.incomplete ||= fields(p.turn).status !== 'completed'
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
