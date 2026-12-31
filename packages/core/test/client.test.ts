import { KIND_GIFT_WRAP } from '@friday/schema'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { describe, expect, it, vi } from 'vitest'
import {
  type ChatMessage,
  type ChatStore,
  conversationId,
  createIdentity,
  FridayClient,
  type FridayClientOptions,
  LAST_SEEN_KEY,
  MemoryChatStore,
  profileLink,
  shortKey,
  WRAP_JITTER_SECONDS,
} from '../src'
import { fakeFactory, MiniRelay, tick } from './helpers'

let clock = 1_000_000
function makeClient(relay: MiniRelay, overrides: Partial<FridayClientOptions> = {}) {
  return new FridayClient({
    identity: createIdentity().identity,
    store: new MemoryChatStore(),
    relays: ['wss://mini'],
    createSocket: relay.factory,
    now: () => ++clock,
    ...overrides,
  })
}

function nextMessage(client: FridayClient): Promise<ChatMessage> {
  return new Promise((resolve) => {
    const off = client.on('message', (m) => {
      if (m.author !== client.pubkey) {
        off()
        resolve(m)
      }
    })
  })
}

describe('FridayClient', () => {
  it('delivers end-to-end encrypted messages between two clients', async () => {
    const relay = new MiniRelay()
    const alice = makeClient(relay)
    const bob = makeClient(relay)
    await alice.start()
    await bob.start()
    await alice.start() // idempotent

    await bob.addContact(alice.identity.npub, 'Alice')
    const received = nextMessage(bob)
    const sent = await alice.send(bob.identity.npub, 'hello **bob**')
    expect(sent.results).toEqual([{ relay: 'wss://mini', ok: true, message: '' }, expect.anything()])
    const message = await received
    expect(message).toEqual(sent.message)
    expect(alice.pool.relays[0]?.authenticated).toBe(true)
    expect(message.text).toBe('hello **bob**')
    // Message payloads remain ciphertext from throwaway keys; kind-0 is public metadata.
    expect(relay.events.filter((e) => e.kind !== 0).every((e) => e.kind === KIND_GIFT_WRAP && e.pubkey !== alice.pubkey)).toBe(true)
    expect(relay.events.some((e) => e.content.includes('hello'))).toBe(false)

    const bobView = await bob.listConversations()
    expect(bobView).toEqual([
      {
        id: message.conversationId,
        participants: message.participants,
        peers: [alice.pubkey],
        title: 'Alice',
        isRequest: false,
        lastMessage: message,
      },
    ])
    const aliceView = await alice.listConversations()
    expect(aliceView[0]).toMatchObject({ isRequest: true, title: shortKey(bob.pubkey) })

    // own copy arrives back via the self-addressed wrap but is not emitted twice
    await alice.idle()
    expect(await alice.readMessages(bob.identity.npub)).toEqual([sent.message])

    // reply by conversation id and by contact name, with structured parts
    const replyReceived = nextMessage(alice)
    await bob.send(message.conversationId, { text: 'hi', parts: [{ type: 'status', state: 'done' }] }, { replyTo: message.id })
    const reply = await replyReceived
    expect(reply).toMatchObject({ replyTo: message.id, parts: [{ type: 'status', state: 'done' }] })
    await bob.send('alice', 'by name')
    await bob.idle()
    expect((await bob.readMessages('ALICE')).map((m) => m.text)).toEqual(['hello **bob**', 'hi', 'by name'])

    alice.stop()
    bob.stop()
  })

  it('resolves conversations and reports errors', async () => {
    const relay = new MiniRelay()
    const client = makeClient(relay)
    await expect(client.resolveConversation('0'.repeat(32))).rejects.toMatchObject({ code: 'unknown_conversation' })
    await expect(client.resolveConversation('nobody')).rejects.toMatchObject({ code: 'invalid_pubkey' })
    const other = createIdentity().identity
    expect(await client.resolveConversation(other.npub)).toEqual({
      id: conversationId([client.pubkey, other.pubkey]),
      participants: [client.pubkey, other.pubkey].sort(),
    })
    await expect(client.send(client.identity.npub, 'me')).rejects.toMatchObject({ code: 'no_recipients' })
  })

  it('manages contacts and display names', async () => {
    const client = makeClient(new MiniRelay(), { now: () => 7 })
    const bob = createIdentity().identity
    const carol = createIdentity().identity
    await expect(client.addContact(client.identity.npub)).rejects.toMatchObject({ code: 'self_contact' })

    const agent = createIdentity().identity
    const info = { platform: 'openclaw', pairedAt: 5 }
    expect(await client.addContact(agent.npub, 'Claw', { agent: info })).toMatchObject({ agent: info })
    expect(await client.addContact(agent.npub, 'Claw 2')).toEqual({
      pubkey: agent.pubkey,
      name: 'Claw 2',
      relays: [],
      addedAt: 7,
      agent: info,
    })
    await client.removeContact(agent.npub)

    expect(await client.addContact(profileLink(bob.pubkey, ['wss://bob']), 'Bob')).toEqual({
      pubkey: bob.pubkey,
      name: 'Bob',
      relays: ['wss://bob'],
      addedAt: 7,
    })
    // re-adding without name/relays keeps existing values
    expect(await client.addContact(bob.npub)).toEqual({ pubkey: bob.pubkey, name: 'Bob', relays: ['wss://bob'], addedAt: 7 })
    expect(await client.addContact(carol.npub)).toEqual({ pubkey: carol.pubkey, relays: [], addedAt: 7 })

    expect(await client.displayName(client.pubkey)).toBe('me')
    expect(await client.displayName(bob.pubkey)).toBe('Bob')
    expect(await client.displayName(carol.pubkey)).toBe(shortKey(carol.pubkey))
    expect(await client.displayName(createIdentity().identity.pubkey)).toMatch(/^npub1/)

    await client.removeContact(bob.npub)
    expect((await client.listContacts()).map((c) => c.pubkey)).toEqual([carol.pubkey])
  })

  it('resumes from the last seen wrap and ignores junk', async () => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    const alice = makeClient(relay)
    const bob = makeClient(relay, { store })
    await bob.start()
    await alice.start()
    const junk = finalizeEvent(
      { kind: KIND_GIFT_WRAP, content: 'garbage', tags: [['p', bob.pubkey]], created_at: 1 },
      generateSecretKey(),
    )
    relay.events.push(junk)
    relay.broadcast(junk)
    await alice.send(bob.identity.npub, 'one')
    await vi.waitFor(async () => expect(await store.getMeta(LAST_SEEN_KEY)).toBeDefined())
    await bob.idle()
    bob.stop()

    const lastSeen = Number(await store.getMeta(LAST_SEEN_KEY))
    const resumed = makeClient(relay, { identity: bob.identity, store })
    const seen: ChatMessage[] = []
    resumed.on('message', (m) => seen.push(m))
    await resumed.start()
    const [socket] = [...relay.sockets].slice(-1)
    expect([...socket!.subs.values()].find((filters) => filters[0]?.kinds?.includes(KIND_GIFT_WRAP))).toEqual([
      { kinds: [KIND_GIFT_WRAP], '#p': [bob.pubkey], since: lastSeen - WRAP_JITTER_SECONDS },
    ])
    expect(seen).toEqual([]) // already stored → not re-emitted
    resumed.stop()
  })

  it('keeps lastSeen monotonic', async () => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    // slightly in the future: every new wrap is older, yet the resume window still includes them
    const future = Math.floor(Date.now() / 1000) + 1
    await store.setMeta(LAST_SEEN_KEY, String(future))
    const bob = makeClient(relay, { store })
    const alice = makeClient(relay)
    await bob.start()
    await alice.start()
    const got = nextMessage(bob)
    await alice.send(bob.identity.npub, 'x')
    await got
    expect(await store.getMeta(LAST_SEEN_KEY)).toBe(String(future))
    bob.stop()
  })

  it('resolves start() after the sync timeout when relays are silent', async () => {
    const { factory } = fakeFactory()
    const client = new FridayClient({
      identity: createIdentity().identity,
      store: new MemoryChatStore(),
      relays: ['wss://silent'],
      createSocket: factory,
      syncTimeoutMs: 5,
    })
    await client.start()
    client.stop()
  })

  it('emits store failures as errors', async () => {
    const relay = new MiniRelay()
    const failing = new MemoryChatStore()
    const store: ChatStore = Object.assign(failing, {
      putMessage: async () => {
        throw new Error('disk full')
      },
    })
    const bob = makeClient(relay, { store })
    const alice = makeClient(relay)
    await bob.start()
    await alice.start()
    const errors: unknown[] = []
    bob.on('error', (e) => errors.push(e))
    await alice.send(bob.identity.npub, 'x')
    await vi.waitFor(() => expect(errors).toHaveLength(1))
    expect(String(errors[0])).toContain('disk full')
    bob.stop()
  })

  it('keeps messages sent within one second in conversation order', async () => {
    const relay = new MiniRelay()
    const now = () => 3_000_000
    const alice = makeClient(relay, { now })
    const bob = makeClient(relay, { now })
    await alice.start()
    await bob.start()
    await alice.send(bob.identity.npub, 'one')
    await alice.send(bob.identity.npub, 'two')
    await vi.waitFor(async () =>
      expect((await bob.readMessages(alice.identity.npub)).map((m) => m.text)).toEqual(['one', 'two']),
    )
    await bob.send(alice.identity.npub, 'three')
    await vi.waitFor(async () =>
      expect((await alice.readMessages(bob.identity.npub)).map((m) => m.text)).toEqual([
        'one',
        'two',
        'three',
      ]),
    )
    expect((await alice.readMessages(bob.identity.npub)).map((m) => m.createdAt)).toEqual([
      3_000_000, 3_000_001, 3_000_002,
    ])
    alice.stop()
    bob.stop()
  })

  it('works with default clock, timeout and socket options', async () => {
    const client = new FridayClient({ identity: createIdentity().identity, store: new MemoryChatStore(), relays: [] })
    await client.start()
    const { message, results } = await client.send(createIdentity().identity.npub, 'offline')
    expect(results).toEqual([])
    expect(Math.abs(message.createdAt - Date.now() / 1000)).toBeLessThan(5)
    client.stop()
    await tick()
  })
})
