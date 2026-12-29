import { describe, expect, it } from 'vitest'
import { createIdentity, FridayClient, MemoryChatStore, conversationId } from '../src'
import { rumorToMessage } from '../src/message'
import { MiniRelay } from './helpers'
// Dynamic loading lets existing boundary regressions execute before the new API exists.
const loadTyping = () => import('../src/human-typing')

const owner = 'a'.repeat(64), author = 'b'.repeat(64), conversation = conversationId([owner, author])
const stream = '00000000-0000-4000-8000-000000000001'
const data = (extra = {}) => ({ v: 1, sender: author, recipient: owner, conversation, stream, startedAt: 10000, seq: 1, state: 'active', at: 10000, ttl: 8000, ...extra })
const message = (extra = {}, envelope = {}) => ({ author, participants: [owner, author], conversationId: conversation, text: '', parts: [{ type: 'x-human-typing', data: data(extra) }], ...envelope })

describe('human typing reserved boundary', () => {
  it('never downgrades malformed reserved envelopes to chat', () => {
    const base = { id: owner, kind: 14, pubkey: author, created_at: 10, content: 'must not leak', tags: [['p', owner]] }
    for (const raw of [JSON.stringify({ v: 99, parts: [{ type: 'x-human-typing', data: {} }] }), JSON.stringify({ v: 1, parts: [{ type: 'x-human-typing', data: {} }, { type: 'status', state: 'INVALID' }] })]) {
      expect(rumorToMessage({ ...base, tags: [...base.tags, ['friday', raw]] })).toBeNull()
    }
  })
  it('keeps even invalid local controls out of message events, history and outbox', async () => {
    const author = createIdentity().identity.pubkey
    const client = new FridayClient({ identity: createIdentity().identity, store: new MemoryChatStore(), relays: [] })
    let visible = 0; client.on('message', () => visible++)
    await expect(client.send(author, { text: 'must not leak', parts: [{ type: 'x-human-typing', data: {} }] })).rejects.toThrow('Invalid encrypted control envelope')
    expect(visible).toBe(0)
    expect(await client.readMessages(author)).toEqual([])
    expect(await client.listConversations()).toEqual([])
    expect(await client.store.getMeta(`friday:outbox:v1:${client.pubkey}`)).toBeUndefined()
    client.stop()
  })
})

describe('authenticated human typing tracker', () => {
  it('accepts an actual two-person DM without Agent pairing and expires on receiver clock', async () => {
    const typing = await loadTyping()
    const t = new typing.HumanTypingTracker(owner)
    expect(t.accept(message(), 10000)).toBe(true)
    expect(t.current(author, conversation, 17999)?.state).toBe('active')
    expect(t.current(author, conversation, 18000)).toBeUndefined()
  })
  it('rejects author/recipient/conversation spoofing, groups, text, mixed parts, unknown fields and clocks', async () => {
    const typing = await loadTyping()
    for (const [d, e] of [ [{ sender: owner }, {}], [{ recipient: author }, {}], [{ conversation: 'wrong' }, {}], [{ v: 2 }, {}], [{ draft: 'private' }, {}], [{ at: 13000 }, {}], [{ at: 2000, startedAt: 2000 }, {}], [{ ttl: 9000 }, {}], [{}, { group: author }], [{}, { text: 'private' }], [{}, { participants: [owner, author, 'c'.repeat(64)] }], [{}, { parts: [message().parts[0], message().parts[0]] }] ] as [object, object][]) {
      expect(new typing.HumanTypingTracker(owner).accept(message(d, e), 10000)).toBe(false)
    }
  })
  it('rejects replay, lower sequences and resurrection after a terminal including terminal-first delivery', async () => {
    const typing = await loadTyping()
    const t = new typing.HumanTypingTracker(owner)
    expect(t.accept(message({ seq: 2, state: 'stopped', at: 10001 }), 10001)).toBe(true)
    expect(t.accept(message(), 10002)).toBe(false)
    expect(t.accept(message({ seq: 3, at: 10002 }), 10002)).toBe(false)
    expect(t.current(author, conversation, 10002)).toBeUndefined()
    const next = { stream: '00000000-0000-4000-8000-000000000002', startedAt: 10003, at: 10003 }
    expect(t.accept(message(next), 10003)).toBe(true)
    expect(t.accept(message({ seq: 4, state: 'stopped', at: 10004 }), 10004)).toBe(false)
    expect(t.current(author, conversation, 10004)?.stream).toBe(next.stream)
    expect(t.accept(message(next), 10004)).toBe(false)
  })
  it('never lets reordered heartbeat time or an overlong stream renew its lease', async () => {
    const typing = await loadTyping()
    const t = new typing.HumanTypingTracker(owner)
    expect(t.accept(message({ seq: 2, at: 10010 }), 10010)).toBe(true)
    expect(t.accept(message({ seq: 3, at: 10009 }), 10011)).toBe(false)
    expect(t.accept(message({ seq: 4, at: 70001 }), 70001)).toBe(false)
  })
})

it('exercises real encrypted local relay controls, terminal/replay and ordinary traffic isolation', async () => {
  const relay = new MiniRelay()
  const make = () => new FridayClient({ identity: createIdentity().identity, store: new MemoryChatStore(), relays: ['wss://mini'], createSocket: relay.factory })
  const a = make(), b = make()
  try {
    await Promise.all([a.start(), b.start()])
    const ordinary: unknown[] = []; b.on('message', m => ordinary.push(m)); a.on('message', m => ordinary.push(m))
    const sent = await a.sendHumanTyping(b.pubkey, true)
    await b.idle()
    const dm = conversationId([a.pubkey, b.pubkey])
    expect(b.humanTyping.current(a.pubkey, dm)?.state).toBe('active')
    expect(ordinary).toEqual([])
    expect(await b.listConversations()).toEqual([])
    expect(await a.readMessages(b.pubkey)).toEqual([])
    expect(await a.store.getMeta(`friday:outbox:v1:${a.pubkey}`)).toBeUndefined()
    expect(relay.events.filter(e => e.kind === 1059).every(e => !e.content.includes('typing'))).toBe(true)
    await a.sendHumanTyping(b.pubkey, false); await b.idle()
    expect(b.humanTyping.current(a.pubkey, dm)).toBeUndefined()
    await a.send(b.pubkey, { text: '', parts: sent!.message.parts }); await b.idle()
    expect(b.humanTyping.current(a.pubkey, dm)).toBeUndefined()
    await a.send(b.pubkey, 'visible'); await b.idle()
    expect((await b.readMessages(a.pubkey)).map(m => m.text)).toEqual(['visible'])
    expect(b.humanTyping.current(a.pubkey, dm)).toBeUndefined()
  } finally { a.stop(); b.stop() }
})
