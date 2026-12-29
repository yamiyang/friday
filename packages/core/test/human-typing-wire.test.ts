import { expect, it, vi } from 'vitest'
import { createIdentity, FridayClient, MemoryChatStore, sealMessage, openWrap, buildRumor, rumorToMessage, conversationId } from '../src'
import { MiniRelay } from './helpers'

it('uses a distinct encrypted rumor kind so old kind-14 chat decoders ignore typing', () => {
  const a = createIdentity().identity, b = createIdentity().identity
  const data = { v: 1, sender: a.pubkey, recipient: b.pubkey, conversation: conversationId([a.pubkey, b.pubkey]), stream: crypto.randomUUID(), seq: 1, startedAt: Date.now(), at: Date.now(), state: 'active', ttl: 8000 }
  const content = { text: '', parts: [{ type: 'x-human-typing', data }] }
  const rumor = buildRumor(a.pubkey, [b.pubkey], content, { createdAt: 10 })
  expect(rumor.kind).toBe(20014)
  const sealed = sealMessage(a, [b.pubkey], content, { createdAt: 10 })
  expect(openWrap(b, sealed.wraps.find(w => w.recipient === b.pubkey)!.event)?.parts?.[0]?.type).toBe('x-human-typing')
  expect(rumorToMessage({ ...rumor, id: 'a'.repeat(64), tags: [['p', b.pubkey]], content: 'not a control' })).toBeNull()
  expect(buildRumor(a.pubkey, [b.pubkey], { text: 'ordinary' }, { createdAt: 10 }).kind).toBe(14)
})

it('renew at 58 seconds preserves a terminal-first stop and rejects the old heartbeat', async () => {
  const relay = new MiniRelay()
  const make = () => new FridayClient({ identity: createIdentity().identity, store: new MemoryChatStore(), relays: ['wss://mini'], createSocket: relay.factory })
  const a = make(), b = make()
  const clock = vi.spyOn(Date, 'now')
  const start = Date.now()
  try {
    await Promise.all([a.start(), b.start()])
    clock.mockReturnValue(start)
    await a.sendHumanTyping(b.pubkey, true); await b.idle()
    clock.mockReturnValue(start + 57000)
    const heartbeat = await a.sendHumanTyping(b.pubkey, true); await b.idle()
    clock.mockReturnValue(start + 58000)
    const stopped = await a.sendHumanTyping(b.pubkey, false); await b.idle()
    const terminalPart = stopped!.message.parts![0]!, heartbeatPart = heartbeat!.message.parts![0]!
    if (!('data' in terminalPart) || !('data' in heartbeatPart)) throw new Error('Missing typing payload')
    expect((terminalPart.data as { stream: string }).stream).not.toBe((heartbeatPart.data as { stream: string }).stream)
    expect(b.humanTyping.current(a.pubkey, conversationId([a.pubkey, b.pubkey]))).toBeUndefined()
    expect(b.humanTyping.accept(heartbeat!.message)).toBe(false)
  } finally { clock.mockRestore(); a.stop(); b.stop() }
})
