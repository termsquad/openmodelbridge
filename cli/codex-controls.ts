import { randomUUID } from 'node:crypto'
import { externalSlots, providerEntries, render, type Settings, type Snapshot, type Speed } from './config.js'
import { manageProvider } from './providers.js'
import { codexGuest } from './platform.js'

type Terminal = { thread: string, model: string, idle: boolean }
type Action = (answer: string) => Promise<void>
type Sample = {
  id: string, start: number, first?: number, last?: number, invalid?: boolean,
  usage?: Settings, speed?: Speed
}

// Only the authenticated TUI's local shell shortcut can open these forms.
// No command is executed and no form is exposed as a tool to a model.
export class CodexControls {
  private form?: { id: string, thread: string, until: number, choices: string[], next?: Action }
  private sample?: Sample
  private model = ''
  private usage?: Settings
  private speed?: Speed

  constructor(private terminal: () => Terminal, private send: (m: Settings) => void,
    private control: (op: string, fields?: Settings) => Promise<Snapshot>,
    private sync: () => Promise<void>, private now = () => performance.now()) {}

  private reset() {
    const { model } = this.terminal()
    if (model === this.model) return
    this.model = model
    this.sample = this.usage = this.speed = undefined
  }

  // Read only events bound to the displayed thread. Count a single stream
  // from turn start through usage, excluding tools, retries and short bursts.
  observe({ method, params: p }: Settings) {
    this.reset()
    if (!method || !p?.threadId || p.threadId !== this.terminal().thread) return
    if (method === 'turn/started') {
      this.sample = { id: p.turn.id, start: this.now() }
      return
    }
    const s = this.sample
    if (!s || !s.id) return
    if (method === 'turn/completed' && p.turn.id === s.id) {
      this.sample = undefined
      if (p.turn.status === 'completed' && s.usage) {
        this.usage = s.usage
        if (!s.invalid && s.speed) this.speed = s.speed
      }
      return
    }
    if (p.turnId !== s.id) return
    if (method === 'item/agentMessage/delta') {
      if (s.usage) s.invalid = true
      s.last = this.now()
      s.first ??= s.last
    } else if (method === 'error' || (method === 'item/completed' &&
        !['userMessage', 'agentMessage'].includes(p.item?.type))) s.invalid = true
    else if (method === 'thread/tokenUsage/updated') {
      const u = p.tokenUsage?.last
      if (s.usage) s.invalid = true
      if (!u || ![u.inputTokens, u.outputTokens].every(n => Number.isSafeInteger(n) && n > 0)) return
      s.usage = { total_input_tokens: u.inputTokens, total_output_tokens: u.outputTokens }
      if (Number.isSafeInteger(u.cachedInputTokens) && u.cachedInputTokens >= 0 && u.cachedInputTokens <= u.inputTokens)
        s.usage.current_usage = { input_tokens: u.inputTokens - u.cachedInputTokens,
          cache_read_input_tokens: u.cachedInputTokens, cache_creation_input_tokens: 0 }
      if (s.first != null && s.last != null && s.last - s.first >= 250 && !u.reasoningOutputTokens)
        s.speed = { Tokens: u.outputTokens, TPS: u.outputTokens * 1000 / (this.now() - s.start) }
    }
  }

  private show(message: string, choices = ['Close'], next?: Action) {
    const id = 'omb-menu-' + randomUUID()
    const { thread } = this.terminal()
    this.form = { id, thread, choices, next, until: this.now() + 30000 }
    this.send({ id, method: 'mcpServer/elicitation/request', params: {
      threadId: thread, turnId: null, serverName: 'OpenModelBridge', environmentId: null, mode: 'form', _meta: null,
      message, requestedSchema: { type: 'object', required: ['choice'],
        properties: { choice: { type: 'string', title: 'Choose an action', enum: choices, default: choices[0] } } },
    } })
  }

  private async providers() {
    const state = await this.control('status')
    if (state.Frozen) throw Error()
    const entries = providerEntries(state, codexGuest ? externalSlots.slice(0, 4) : externalSlots)
    const page = (offset: number): void => {
      const current = entries.slice(offset, offset + 4)
      const lines = current.map(({ slot: i, name }) => {
        const item = state.Providers[i]
        const status = item.Disabled ? 'disabled' : state.Available[i] ? (item.Models?.length ?? 0) + ' models'
          : item.Keyring ? 'keyring unavailable' : 'offline'
        return name + ' · ' + status
      })
      this.show(lines.join('\n') + '\nUse omb in a separate terminal to connect or rotate a key.',
        ['Close', ...current.map(p => p.name), ...(offset + 4 < entries.length ? ['More providers'] : [])], async name => {
          if (name === 'More providers' && offset + 4 < entries.length) return page(offset + 4)
          const entry = current.find(p => p.name === name)
          if (!entry) return
          const i = entry.slot
          const options = ['Cancel', 'Connect', 'Refresh', state.Providers[i].Disabled ? 'Enable' : 'Disable', 'Disconnect']
          this.show(name, options, async action => {
            if (action === 'Cancel') return
            if (action === 'Connect') return this.show('Run omb in a separate terminal. Reopen Codex to load new models.')
            const command = action.toLowerCase() + ' ' + entry.code
            const apply = async (choice?: string) => {
              const confirmed = async () => choice === 'Confirm' ? 'yes' : 'no'
              if (!await manageProvider(command, confirmed, this.control, state)) return
              await this.sync()
              const updated = await this.control('status')
              const status = updated.Providers[i].Disabled ? 'disabled' : updated.Available[i] ? 'enabled' : 'offline'
              this.show(name + ' is ' + status + '. Reopen Codex to reload the model list.')
            }
            if (action === 'Disable' || action === 'Disconnect') {
              const effect = action === 'Disconnect' ? 'forget the key' : 'keep the key'
              this.show(action + ' ' + name + ' and ' + effect + '? This affects Claude Code and Codex.',
                ['Cancel', 'Confirm'], apply)
            } else await apply()
          })
        })
    }
    page(0)
  }

  async client(m: Settings) {
    this.reset()
    const { thread, idle } = this.terminal()
    try {
      if (typeof m.id === 'string' && m.id.startsWith('omb-menu-')) {
        const f = this.form
        if (!f || m.id !== f.id) return true
        this.form = undefined
        const answer = m.result?.content?.choice
        if (!m.method && !m.error && idle && thread === f.thread && this.now() < f.until &&
            m.result?.action === 'accept' && f.choices.includes(answer)) await f.next?.(answer)
        return true
      }
      if (m.method !== 'thread/shellCommand' || typeof m.params?.command !== 'string') return false
      const cmd = m.params.command.trim()
      if (!/^omb(?:\s|$)/.test(cmd)) return false
      if (!idle || !thread || m.params.threadId !== thread || this.form ||
          !['omb', 'omb providers', 'omb status'].includes(cmd)) {
        this.send({ id: m.id, error: { code: -32600, message: 'When idle, use !omb providers or !omb status.' } })
        return true
      }
      this.send({ id: m.id, result: {} })
      // The pinned TUI queues subsequent input until the local shell shortcut
      // finishes. Acknowledge it only on this socket, outside both histories.
      const turn = { id: randomUUID(), clientTurnId: null, rootTurnId: null, items: [], itemsView: 'full',
        error: null, startedAt: null, completedAt: null, durationMs: null }
      this.send({ method: 'turn/started', params: { threadId: thread, turn: { ...turn, status: 'inProgress' } } })
      this.send({ method: 'turn/completed', params: { threadId: thread, turn: { ...turn, status: 'completed' } } })
      if (cmd === 'omb status')
        this.show(render({ model: { id: this.model }, context_window: this.usage }, this.speed, 'OpenAI',
          this.model.startsWith('omb/custom') ? await this.control('status') : undefined))
      else await this.providers()
    } catch {
      this.show('Could not verify provider status. Check omb providers in a separate terminal.')
    }
    return true
  }
}
