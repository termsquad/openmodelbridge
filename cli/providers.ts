import { parseCommand } from './config.js'

// Both the terminal and the slash command require an explicit choice before a
// provider's shared credentials or availability can change.
export async function manageProvider(
  input: string,
  ask: (prompt: string) => Promise<string>,
  send: (op: string, fields: { Slot: number }) => Promise<unknown>,
) {
  const [op, Slot] = parseCommand(input)
  if (!Slot || op === 'connect') throw Error('Run omb to connect a provider.')
  if (op === 'disable' || op === 'disconnect') {
    const effect = op === 'disconnect' ? 'forget the key' : 'keep the key in memory'
    const answer = await ask(`This affects all enabled integrations. ${input} and ${effect}? [yes/no] `)
    if (answer !== 'yes') return false
  }
  await send(op, { Slot })
  return true
}
