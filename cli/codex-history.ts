import type { Settings } from './config.js'

export const maxItems = 4096
export const maxHistory = 8 * 1024 * 1024
const batchLimit = 1024 * 1024

// The native app-server advertises its own tools as developer context.
// Each destination supplies its own definitions, never the source account's.
export function localToolDefinitions(v: Settings) {
  return v.type === 'additional_tools' && v.role === 'developer' && Array.isArray(v.tools) &&
    Object.keys(v).every(key => ['type', 'id', 'role', 'tools'].includes(key))
}

// Strip wire metadata identically on live transfer and on rollout verification.
export function toolItem(v: Settings): Settings {
  const { type, name, call_id } = v
  if (typeof call_id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,180}$/.test(call_id) ||
      v.namespace != null || (v.status != null && v.status !== 'completed')) throw Error()
  if ((type === 'function_call_output' || type === 'custom_tool_call_output') && typeof v.output === 'string')
    return { type, call_id, output: v.output }
  if (type === 'custom_tool_call_output' && Array.isArray(v.output) && v.output.length &&
      v.output.every(part => part?.type === 'input_text' && typeof part.text === 'string' &&
        Object.keys(part).every(key => key === 'type' || key === 'text')))
    return { type, call_id, output: v.output.map(part => part.text).join('\n') }
  if (type === 'custom_tool_call' && (name === 'apply_patch' || name === 'exec') && typeof v.input === 'string' && v.input)
    return { type, name, input: v.input, call_id }
  if (type === 'function_call' && typeof v.arguments === 'string' && v.arguments.length <= batchLimit) {
    const a = JSON.parse(v.arguments)
    if ((name === 'exec_command' && typeof a.cmd === 'string') ||
        (name === 'apply_patch' && typeof a.input === 'string' && a.input) ||
        (name === 'write_stdin' && Number.isSafeInteger(a.session_id) && typeof a.chars === 'string'))
      return { type, name, arguments: v.arguments, call_id }
  }
  throw Error()
}

export const itemBytes = (item: Settings) => Buffer.byteLength(JSON.stringify(item)) + 1

// Preflight every boundary before the first RPC. A tool exchange must never
// straddle two injections, even during recovery of an external tail.
export async function injectTurns(items: Settings[], send: (batch: Settings[]) => Promise<unknown>) {
  const starts: number[] = [0]
  let batch = 1, turn = 0, start = 0
  for (const [i, item] of items.entries()) {
    if (item.role === 'user') {
      start = i
      turn = 0
    }
    const bytes = itemBytes(item)
    turn += bytes
    if (turn >= batchLimit) throw Error()
    batch += bytes
    if (batch > batchLimit) {
      starts.push(start)
      batch = 1 + turn
    }
  }
  if (items.length)
    for (const [i, offset] of starts.entries()) await send(items.slice(offset, starts[i + 1]))
}

export function fitsTurn(bytes: number) {
  return bytes < batchLimit
}
