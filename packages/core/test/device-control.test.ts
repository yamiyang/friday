import { describe, expect, it, vi } from 'vitest'
import { createIdentity, FridayClient, MemoryChatStore, conversationId, openWrap, type DeviceControl, createGroup } from '../src'
import { createRumor, createSeal, createWrap } from 'nostr-tools/nip59'
import type { ChatMessage } from '../src/message'
import { startRelay } from '../../../apps/relay/src/server'
import { SqliteEventStore } from '../../../apps/relay/src/store'
import { MiniRelay } from './helpers'

const load = () => import('../src/device-control')
const sender = 'a'.repeat(64), recipient = 'b'.repeat(64)
const uuid = '00000000-0000-4000-8000-000000000001'
const base = (extra = {}) => ({ v: 1, type: 'list-request', sender, recipient, conversation: conversationId([sender, recipient]), requestId: uuid, at: 10000, expiresAt: 190000, ...extra })
function rawWrap(a: ReturnType<typeof createIdentity>['identity'], b: ReturnType<typeof createIdentity>['identity'], raw: string, opts: { text?: string; tags?: string[][] } = {}) {
  const rumor = createRumor({ kind: 14, created_at: 10, content: opts.text ?? '', tags: [['p', b.pubkey], ['friday', raw], ...(opts.tags ?? [])] }, a.secretKey)
  return createWrap(createSeal(rumor, a.secretKey, b.pubkey), b.pubkey)
}
const envelope = (data: unknown, extra = {}) => JSON.stringify({ v: 1, parts: [{ type: 'x-device-control', data }], ...extra })

it('checks the synchronous publication guard after conversation resolution before any wrap publication', async () => {
  const client = new FridayClient({ identity: createIdentity().identity, store: new MemoryChatStore(), relays: [] })
  const peer = createIdentity().identity.pubkey
  const resolveConversation = client.resolveConversation.bind(client)
  let release!: () => void
  const entered = new Promise<void>(resolve => {
    vi.spyOn(client, 'resolveConversation').mockImplementationOnce(async to => {
      resolve(); await new Promise<void>(done => { release = done })
      return resolveConversation(to)
    })
  })
  const publish = vi.spyOn(client.pool, 'publish').mockResolvedValue([])
  let allowed = true
  const now = Date.now()
  const data = base({ sender: client.pubkey, recipient: peer, conversation: conversationId([client.pubkey, peer]), at: now, expiresAt: now + 60000 }) as DeviceControl
  const send = client.sendDeviceControl.bind(client) as (to: string, data: DeviceControl, guard?: () => boolean) => Promise<unknown[]>
  try {
    const work = send(peer, data, () => allowed)
    await entered; allowed = false; release()
    await work.catch(() => undefined)
    expect(publish).not.toHaveBeenCalled()
    await send(peer, data)
    expect(publish).toHaveBeenCalledTimes(2)
  } finally { client.stop() }
})

describe('device raw reserved boundary', () => {
  it('rejects malformed/unknown/mixed/duplicate reserved envelopes instead of downgrading to chat', () => {
    const a = createIdentity().identity, b = createIdentity().identity
    for (const raw of [envelope({}, { v: 99 }), '{"x-device-control":', JSON.stringify({ v: 1, parts: [{ type: 'x-device-control', data: {} }, { type: 'status', state: 'INVALID' }] }), envelope({}), envelope(base(), { hidden: true })]) {
      expect(openWrap(b, rawWrap(a, b, raw, { text: 'must not become chat' }))).toBeNull()
    }
  })
  it('rejects invalid local controls before durable/history/message paths', async () => {
    const a = new FridayClient({ identity: createIdentity().identity, store: new MemoryChatStore(), relays: [] })
    const b = createIdentity().identity
    let visible = 0; a.on('message', () => visible++)
    try {
      await expect(a.send(b.pubkey, { text: 'hidden', parts: [{ type: 'x-device-control', data: {} }] })).rejects.toThrow()
      expect(visible).toBe(0)
      expect(await a.readMessages(b.pubkey)).toEqual([])
      expect(await a.store.getMeta(`friday:outbox:v1:${a.pubkey}`)).toBeUndefined()
    } finally { a.stop() }
  })
})

describe('strict device protocol', () => {
  it('validates all five payload types and preserves response request IDs', async () => {
    const { parseDeviceControl, deviceControlPart } = await load()
    for (const d of [base(), base({ type: 'list-result', devices: [{ deviceId: uuid, name: '本机', platform: 'linux', online: true }] }), base({ type: 'exec-request', deviceId: uuid, command: 'pwd', cwd: '/', timeoutMs: 120000 }), base({ type: 'exec-result', deviceId: uuid, status: 'completed', stdout: 'ok', stderr: '', exitCode: 0, signal: null, truncated: false }), base({ type: 'cancel-request', deviceId: uuid, targetRequestId: uuid })]) {
      expect(parseDeviceControl(d)).toEqual(d)
      expect(deviceControlPart(d as never)).toEqual({ type: 'x-device-control', data: d })
    }
  })
  it('accepts optional session only on discovery responses and execution/cancel requests; normalizes UUIDs', async () => {
    const { parseDeviceControl } = await load()
    const session = 'ABCDEF00-0000-4000-8000-000000000001'
    for (const d of [base({ type: 'list-result', devices: [], session }), base({ type: 'exec-request', deviceId: session, command: 'pwd', requestId: session, session }), base({ type: 'cancel-request', deviceId: session, targetRequestId: session, session })]) {
      const parsed = parseDeviceControl(d) as any
      expect(parsed?.session).toBe(session.toLowerCase())
      if ('deviceId' in d) expect(parsed?.deviceId).toBe(session.toLowerCase())
      if ('targetRequestId' in d) expect(parsed?.targetRequestId).toBe(session.toLowerCase())
      for (const invalid of ['', 'bad', null, 1]) expect(parseDeviceControl({ ...d, session: invalid })).toBeUndefined()
    }
    expect(parseDeviceControl(base({ session }))).toBeUndefined()
    expect(parseDeviceControl(base({ type: 'exec-result', deviceId: uuid, status: 'completed', session }))).toBeUndefined()
  })
  it('rejects strict-field, clock, identity, type and size violations', async () => {
    const { parseDeviceControl, deviceControlPart } = await load()
    const invalid = [null, [], base({ v: 2 }), base({ sender: 'g'.repeat(64) }), base({ sender: recipient }), base({ conversation: 'wrong' }), base({ requestId: 'bad' }), base({ at: -1 }), base({ at: 1.5 }), base({ expiresAt: 10000 }), base({ expiresAt: 190001 }), base({ unknown: 1 }), base({ type: 'unknown' }), base({ type: 'list-request', devices: [] }), base({ type: 'list-result', devices: Array(17).fill({ deviceId: uuid, name: '', platform: '', online: true }) }), ...[{ name: 'x'.repeat(65) }, { platform: 'x'.repeat(33) }, { online: 1 }, { deviceId: 'bad' }, { extra: true }].map(x => base({ type: 'list-result', devices: [{ deviceId: uuid, name: '', platform: '', online: true, ...x }] })), ...[{ command: '' }, { command: 'x'.repeat(8001) }, { cwd: 'x'.repeat(1025) }, { timeoutMs: 0 }, { timeoutMs: 120001 }, { timeoutMs: 1.5 }, { deviceId: 'bad' }].map(x => base({ type: 'exec-request', deviceId: uuid, command: 'pwd', ...x })), ...[{ status: 'unknown' }, { stdout: 'x'.repeat(8001) }, { stdout: '界'.repeat(6000) }, { stderr: 1 }, { exitCode: Infinity }, { signal: 1 }, { truncated: 1 }, { error: 'arbitrary secret detail' }].map(x => base({ type: 'exec-result', deviceId: uuid, status: 'failed', ...x })), base({ type: 'cancel-request', deviceId: uuid, targetRequestId: 'bad' })]
    for (const d of invalid) { expect(parseDeviceControl(d), JSON.stringify(d)?.slice(0, 140)).toBeUndefined(); expect(() => deviceControlPart(d as never)).toThrow() }
  })
})

it('encrypted dual clients isolate device controls, retain correlated responses, reject stale/spoofed traffic', async () => {
  const relay = new MiniRelay()
  const make = () => new FridayClient({ identity: createIdentity().identity, store: new MemoryChatStore(), relays: ['wss://mini'], createSocket: relay.factory, now: () => 10 })
  const a = make(), b = make()
  const received: ChatMessage[] = [], replies: ChatMessage[] = [], ordinary: ChatMessage[] = []
  b.on('deviceControl' as never, ((m: ChatMessage) => received.push(m)) as never)
  a.on('deviceControl' as never, ((m: ChatMessage) => replies.push(m)) as never)
  a.on('message', m => ordinary.push(m)); b.on('message', m => ordinary.push(m))
  try {
    await Promise.all([a.start(), b.start()])
    const now = Date.now()
    const request = base({ sender: a.pubkey, recipient: b.pubkey, conversation: conversationId([a.pubkey, b.pubkey]), at: now, expiresAt: now + 180000 })
    const sendA = (a as unknown as { sendDeviceControl(to: string, d: unknown): Promise<unknown[]> }).sendDeviceControl.bind(a)
    const sendB = (b as unknown as { sendDeviceControl(to: string, d: unknown): Promise<unknown[]> }).sendDeviceControl.bind(b)
    expect((await sendA(b.pubkey, request)).length).toBe(2)
    await Promise.all([a.idle(), b.idle()])
    expect(received).toHaveLength(1); expect(replies).toHaveLength(0)
    const response = { ...request, sender: b.pubkey, recipient: a.pubkey, type: 'list-result', devices: [] }
    await sendB(a.pubkey, response); await Promise.all([a.idle(), b.idle()])
    expect(replies).toHaveLength(1)
    expect((replies[0]!.parts![0] as { data: { requestId: string } }).data.requestId).toBe(uuid)
    await sendA(b.pubkey, { ...request, type: 'exec-request', deviceId: uuid, command: 'pwd' }); await b.idle()
    await sendB(a.pubkey, { ...request, sender: b.pubkey, recipient: a.pubkey, type: 'exec-result', deviceId: uuid, status: 'completed' }); await a.idle()
    expect(replies).toHaveLength(2)
    for (const d of [{ ...request, sender: b.pubkey }, { ...request, recipient: a.pubkey }, { ...request, at: now - 200000, expiresAt: now - 20000 }, { ...request, at: Date.now() + 3000, expiresAt: Date.now() + 4000 }]) await expect(sendA(b.pubkey, d)).rejects.toThrow()
    for (const [d, opts] of [[{ ...request, sender: b.pubkey }, {}], [{ ...request, at: now - 200000, expiresAt: now - 20000 }, {}], [{ ...request, at: Date.now() + 5000, expiresAt: Date.now() + 6000 }, {}], [request, { text: 'hidden' }], [request, { tags: [['p', 'c'.repeat(64)]] }], [request, { tags: [['group', b.pubkey]] }], [request, { tags: [['friday-system', '{"v":1,"text":"hidden"}']] }], [request, { tags: [['e', uuid]] }], [request, { tags: [['friday', envelope(request)]] }]] as [unknown, { text?: string; tags?: string[][] }][]) await a.pool.publish(rawWrap(a.identity, b.identity, envelope(d), opts))
    await b.idle()
    expect(received).toHaveLength(2)
    expect(ordinary).toEqual([])
    for (const c of [a, b]) {
      expect(await c.listConversations()).toEqual([])
      expect(await c.readMessages(c === a ? b.pubkey : a.pubkey)).toEqual([])
      expect(await c.store.getMeta(`friday:outbox:v1:${c.pubkey}`)).toBeUndefined()
    }
    expect(relay.events.filter(e => e.kind === 1059).every(e => !e.content.includes('list-request'))).toBe(true)
    await a.send(b.pubkey, 'ordinary'); await b.idle()
    expect((await b.readMessages(a.pubkey)).map(m => m.text)).toEqual(['ordinary'])
  } finally { a.stop(); b.stop() }
})

it('real loopback relay authenticates encrypted request/response and leaves reopened clients without history', async () => {
  const store = new SqliteEventStore(':memory:')
  const relay = await startRelay({ store, host: '127.0.0.1', port: 0 })
  const identityA = createIdentity().identity, identityB = createIdentity().identity
  const a = new FridayClient({ identity: identityA, store: new MemoryChatStore(), relays: [relay.url] })
  const bStore = new MemoryChatStore()
  const b = new FridayClient({ identity: identityB, store: bStore, relays: [relay.url], now: () => 10 })
  let reopened: FridayClient | undefined
  try {
    await Promise.all([a.start(), b.start()])
    const now = Date.now()
    const d = base({ sender: a.pubkey, recipient: b.pubkey, conversation: conversationId([a.pubkey, b.pubkey]), at: now, expiresAt: now + 180000 }) as DeviceControl
    const controls: ChatMessage[] = [], ordinary: ChatMessage[] = []
    b.on('deviceControl', m => controls.push(m)); a.on('message', m => ordinary.push(m)); b.on('message', m => ordinary.push(m))
    const results = await a.sendDeviceControl(b.pubkey, d)
    expect(results).toHaveLength(2); expect(results.every(r => r.ok)).toBe(true)
    await expect.poll(() => controls.length).toBe(1)
    const reply = new Promise<ChatMessage>(resolve => { const off = a.on('deviceControl', m => { off(); resolve(m) }) })
    await b.sendDeviceControl(a.pubkey, { ...d, sender: b.pubkey, recipient: a.pubkey, type: 'list-result', devices: [] })
    expect(((await reply).parts![0] as { data: DeviceControl }).data.requestId).toBe(uuid)
    const wraps = await store.query([{ kinds: [1059] }], 100)
    expect(wraps).toHaveLength(4)
    expect(wraps.every(w => !w.content.includes('x-device-control'))).toBe(true)
    expect(wraps.filter(w => openWrap(identityB, w)?.author === a.pubkey)).toHaveLength(1)
    expect(ordinary).toEqual([])
    expect(await a.listConversations()).toEqual([]); expect(await b.listConversations()).toEqual([])
    expect(await bStore.getMeta('lastSeen')).toBeUndefined()
    expect(await a.store.getMeta(`friday:outbox:v1:${a.pubkey}`)).toBeUndefined()
    b.stop()
    reopened = new FridayClient({ identity: identityB, store: bStore, relays: [relay.url] })
    let replay = 0; reopened.on('deviceControl', () => replay++)
    await reopened.start(); await reopened.idle()
    expect(replay).toBe(1) // Memory replay protection is not durable execution idempotency.
    expect(await reopened.readMessages(a.pubkey)).toEqual([])
    expect(await reopened.listConversations()).toEqual([])
  } finally { a.stop(); b.stop(); reopened?.stop(); await relay.close(); await store.close() }
})

it('rejects non-DM/group sends and keeps generic valid controls ephemeral', async () => {
  const a = new FridayClient({ identity: createIdentity().identity, store: new MemoryChatStore(), relays: [] })
  const peer = createIdentity().identity.pubkey
  try {
    const now = Date.now()
    const d = base({ sender: a.pubkey, recipient: peer, conversation: conversationId([a.pubkey, peer]), at: now, expiresAt: now + 10000 }) as DeviceControl
    const group = createGroup(); await a.joinGroup(group, 'synthetic')
    await expect(a.sendDeviceControl(group.pubkey, { ...d, recipient: group.pubkey, conversation: conversationId([a.pubkey, group.pubkey]) })).rejects.toThrow()
    const third = createIdentity().identity.pubkey
    const id = conversationId([a.pubkey, peer, third])
    await a.store.putMessage({ id: 'c'.repeat(64), author: peer, participants: [a.pubkey, peer, third], conversationId: id, text: 'fixture', createdAt: 1 })
    await expect(a.sendDeviceControl(id, d)).rejects.toThrow()
    let visible = 0; a.on('message', () => visible++)
    await a.send(peer, { text: '', parts: [(await load()).deviceControlPart(d)] })
    expect(visible).toBe(0)
    expect(await a.readMessages(peer)).toEqual([])
    expect(await a.store.getMeta(`friday:outbox:v1:${a.pubkey}`)).toBeUndefined()
  } finally { a.stop() }
})
