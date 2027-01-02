function providerLabel(p) {
  const count = p.count ? ' · ' + p.count + (p.count === 1 ? ' model' : ' models') : ''
  return p.name + ' · ' + p.status + count + (p.stale ? ' · stale catalog' : '')
}

function actions(p) {
  if (p.status === 'Not connected') return [['Connect', 'connect']]
  const options =
    p.status === 'Disabled'
      ? [['Enable', 'enable']]
      : [
          ['Refresh models', 'refresh'],
          ['Disable (keep key)', 'disable'],
        ]
  return [...options, ['Update API key', 'connect'], ['Disconnect (forget key)', 'disconnect']]
}

async function manage($, providers, run) {
  const native = 'Anthropic · Native subscription'
  const hint = 'Use /model to switch models. Switching providers may share previous context.'
  const labels = providers.map(providerLabel)
  let selected, action
  try {
    let offset = 0
    for (;;) {
      const page = labels.slice(offset, offset + 3)
      if (offset + 3 < labels.length) page.push('More providers')
      else page.push('Close')
      const choice = await $.ui.ask(native + '\nManage a provider. Never enter keys here.', page)
      if (choice === 'More providers' && offset + 3 < labels.length) {
        offset += 3
        continue
      }
      if (page.includes(choice)) selected = providers[labels.indexOf(choice)]
      break
    }
    if (selected) {
      const options = actions(selected)
      // Claude Code accepts four choices. Escape cancels the prompt.
      const choices = options.map(([label]) => label)
      if (choices.length < 4) choices.push('Cancel')
      const answer = await $.ui.ask(providerLabel(selected) + '\nNever enter keys here.', choices)
      action = options.find(([label]) => label === answer)?.[1]
    }
  } catch {
    // Dismissed or noninteractive. Never execute free-form input.
    action = undefined
  }
  if (action) {
    const result = await run(action + ' ' + selected.code)
    if (result !== null) return result
  }
  const lines = [native]
  for (const p of providers) {
    lines.push(providerLabel(p))
    for (const [label, verb] of actions(p))
      lines.push('  ' + label + '  /providers ' + verb + ' ' + p.code)
  }
  return [...lines, hint].join('\n')
}

export function register(on) {
  on('tool.call', { tool: 'Bash' }, async ($, event, next) => {
    const reply = await next(event)
    if (reply.isError !== true || reply.deny ||
        reply.text !== 'Exit code 1\nbwrap: Creating new namespace failed: nesting depth or /proc/sys/user/max_*_namespaces exceeded (ENOSPC)')
      return reply
    try {
      const script = '__CLI__'.replace(/cli\.js$/, 'claude-executor.js')
      // Allow for staging and writeback within Claude's process.run ceiling.
      // The observer enforces the exact approved timeout on the worker.
      const child = await $.process.run(['__NODE__', script, 'run'], {
        stdin: JSON.stringify(event), timeoutMs: 600000,
      })
      if (child.exitCode !== 0 || !child.stdout) return reply
      const { stdout, stderr, code } = JSON.parse(child.stdout)
      if (code !== 0) return { deny: 'Isolated Bash failed. ' + (stderr || stdout) }
      return { result: { stdout, stderr, interrupted: false } }
    } catch { return reply }
  })
  on('session.start', async ($, event, next) => {
    await $.command.register({ name: 'providers', description: 'Manage model providers' })
    await $.command.register({
      name: 'status-line',
      description: 'Turn the OpenModelBridge status line on or off',
    })
    return next(event)
  })
  for (const command of ['providers', 'status-line']) {
    on('command.run', { command }, async ($, event) => {
      const args = event.args.trim()
      const valid =
        command === 'providers'
          ? /^(?:(?:connect|enable|disable|disconnect|refresh) (?:(?:ci|cc|rp|fw|od|oc|omp|zai|kimi|mm|mimo|ali|step|or|ds|hyper|wafer)(?:-[1-9][0-9]*)?|custom[1-9][0-9]*))?$/
          : /^(?:on|off)?$/
      if (!valid.test(args))
        return {
          text: 'Invalid option. Never enter credentials in Claude Code.',
          isTextDisplayOnly: true,
        }
      try {
        const run = async (option) => {
          if (!valid.test(option)) throw Error()
          if (/^(disable|disconnect) /.test(option)) {
            const forget = option.startsWith('disconnect ')
            const choice = forget ? 'Forget key' : 'Disable'
            const effect = forget ? 'forget the key' : 'keep the key'
            const question = option + ' and ' + effect + '? This affects all enabled integrations.'
            try {
              if ((await $.ui.ask(question, ['Cancel', choice])) !== choice) return null
            } catch {
              return null
            }
          }
          const result = await $.process.run(['__NODE__', '__CLI__', command, option])
          if (result.exitCode !== 0) throw Error()
          return result.stdout.trim()
        }
        let text = await run(args)
        if (command === 'providers' && !args) text = await manage($, JSON.parse(text), run)
        return { text: text ?? 'Cancelled.', isTextDisplayOnly: true }
      } catch {}
      return {
        text: 'OpenModelBridge unavailable. Run setup in a separate terminal.',
        isTextDisplayOnly: true,
      }
    })
  }
}
