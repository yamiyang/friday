import { expect, it } from 'vitest'
import { createIdentity, FridayClient, MemoryChatStore, type ChatMessage } from '../src'
import { MiniRelay } from './helpers'

it('actual client receive preserves every encrypted snapshot live, drops it at rest and isolates another agent', async () => {
  const relay = new MiniRelay()
  let clock = 1000000
  const make = () => new FridayClient({ identity: createIdentity().identity, store: new MemoryChatStore(), relays: ['wss://mini'], createSocket: relay.factory, now: () => ++clock })
  const owner = make(), a = make(), b = make()
  try {
    await Promise.all([owner.start(), a.start(), b.start()])
    const aMessages: ChatMessage[] = [], bMessages: ChatMessage[] = []
    a.on('message', m => aMessages.push(m)); b.on('message', m => bMessages.push(m))
    for (const text of ['first fixture', 'modified fixture', '', undefined]) {
      await owner.send(a.pubkey, { text: 'hi', ...(text !== undefined && { system: { v: 1 as const, text } }) })
    }
    await expect.poll(() => aMessages.length).toBe(4)
    expect(aMessages.map(m => m.system?.text)).toEqual(['first fixture', 'modified fixture', '', undefined])
    expect(bMessages).toHaveLength(0)
    const history = await a.store.listMessages(aMessages[0]!.conversationId)
    expect(history).toHaveLength(4)
    expect(history.every(m => m.system === undefined)).toBe(true)
    expect(relay.events.some(e => e.content.includes('fixture'))).toBe(false)
  } finally { owner.stop(); a.stop(); b.stop() }
})
