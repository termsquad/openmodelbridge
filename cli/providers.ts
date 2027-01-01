import { parseCommand, type Snapshot } from './config.js'

// Both the terminal and the slash command require an explicit choice before a
// provider's shared credentials or availability can change.
export async function manageProvider(
  input: string,
  ask: (prompt: string) => Promise<string>,
  send: (op: string, fields: { Slot: number; Code?: string }) => Promise<unknown>,
  state?: Snapshot,
) {
  const [op, Slot] = parseCommand(input, state)
  if (!Slot || op === 'connect') throw Error('Run omb to connect a provider.')
  if (op === 'disable' || op === 'disconnect') {
    const effect = op === 'disconnect' ? 'forget the key' : 'keep the key'
    const answer = await ask(`This affects all enabled integrations. ${input} and ${effect}? [yes/no] `)
    if (answer !== 'yes') return false
  }
  const Code = state?.Providers[Slot].Code
  await send(op, Code ? { Slot, Code } : { Slot })
  return true
}
