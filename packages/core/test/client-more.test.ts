import { afterEach, expect, test, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { finalizeEvent, type NostrEvent } from 'nostr-tools/pure'
import { conversationId, createIdentity, FridayClient, MemoryChatStore } from '../src'
import * as wrap from '../src/wrap'
import { HUMAN_TYPING_WINDOW_MS } from '../src/human-typing'
import { MiniRelay } from './helpers'

const clients: FridayClient[] = []
function fixture(relay?: MiniRelay) {
  const store = new MemoryChatStore()
  const client = new FridayClient({
    identity: createIdentity().identity,
    store,
    relays: relay ? ['wss://mini'] : [],
    createSocket: relay?.factory,
  })
  clients.push(client)
  return { client, store }
}
afterEach(() => {
  for (const client of clients.splice(0)) client.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

test('failed group reads can be retried, and corrupt profile data is ignored', async () => {
  const { client, store } = fixture()
  const read = vi.spyOn(store, 'getMeta').mockRejectedValueOnce(Error('storage unavailable'))
  await expect(client.listConversations()).rejects.toThrow('storage unavailable')
  expect(await client.listConversations()).toEqual([])
  expect(read).toHaveBeenCalledTimes(2)
  await store.setMeta('profile.event:' + client.pubkey, '{broken')
  expect(await client.profile(client.pubkey)).toEqual({})
})

test('legacy stores recover after a failed contact removal without losing the incarnation', async () => {
  const { client, store } = fixture()
  Object.defineProperty(store, 'updateContact', { value: undefined })
  const peer = createIdentity().identity.pubkey
  await store.putContact({ pubkey: peer, incarnation: 'first', relays: [], addedAt: 3 })
  vi.spyOn(store, 'removeContact').mockRejectedValueOnce(Error('busy'))
  await expect(client.removeContact(peer)).rejects.toThrow('busy')
  expect(await client.addContact(peer, 'Renamed')).toMatchObject({
    name: 'Renamed',
    incarnation: 'first',
  })
  await client.removeContact(peer)
  expect(await client.listContacts()).toEqual([])
})

test('outbox timer retries unacknowledged wraps and reports a storage failure', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const { client } = fixture()
  const errors = vi.fn()
  client.on('error', errors)
  await client.start()
  const peer = createIdentity().identity.pubkey
  await client.send(peer, 'retry')
  const publish = vi
    .spyOn(client.pool, 'publish')
    .mockResolvedValue([{ relay: 'mini', ok: true, message: '' }])
  await vi.advanceTimersByTimeAsync(5000)
  expect(publish).toHaveBeenCalledTimes(2)
  vi.spyOn(client.outbox, 'flush').mockRejectedValueOnce(Error('disk'))
  await vi.advanceTimersByTimeAsync(5000)
  expect(errors).toHaveBeenCalledWith(Error('disk'))
  client.stop()
  await vi.advanceTimersByTimeAsync(5000)
  expect(errors).toHaveBeenCalledOnce()
})

test('a successful retry for an old message does not inflate a new send result', async () => {
  const { client } = fixture()
  const peer = createIdentity().identity.pubkey
  await client.send(peer, 'retry')
  const publish = vi
    .spyOn(client.pool, 'publish')
    .mockResolvedValue([{ relay: 'mini', ok: true, message: '' }])
  const sent = await client.send(peer, 'new')
  expect(publish).toHaveBeenCalledTimes(4)
  expect(sent.results).toHaveLength(2)
})

test('a self-only participant projection cannot register remote activity', async () => {
  const { client } = fixture()
  const peer = createIdentity().identity.pubkey
  const sealed = wrap.sealMessage(client.identity, [peer], { text: 'message' }, { createdAt: 1 })
  // Simulate a malformed result at the serializer boundary.
  sealed.message.participants = [client.pubkey, client.pubkey]
  vi.spyOn(wrap, 'sealMessage').mockReturnValueOnce(sealed)
  const note = vi.spyOn(client.activity, 'noteSend')
  await client.send(peer, 'message')
  expect(note).not.toHaveBeenCalled()
})

test('a paired agent can signal activity for an actual request without adding history', async () => {
  const relay = new MiniRelay()
  const { client } = fixture(relay)
  const { client: agent } = fixture(relay)
  await client.addContact(agent.pubkey, 'Friday', { agent: { platform: 'friday', pairedAt: 1 } })
  await Promise.all([client.start(), agent.start()])
  const sent = await client.send(agent.pubkey, 'request')
  const conversation = sent.message.conversationId
  const changed = vi.fn()
  client.on('activity', changed)
  await agent.send(client.pubkey, {
    text: '',
    parts: [
      {
        type: 'x-agent-activity',
        data: {
          v: 1,
          owner: client.pubkey,
          agent: agent.pubkey,
          conversation,
          request: sent.message.id,
          seq: 1,
          state: 'active',
          at: Date.now(),
          ttl: 8000,
        },
      },
    ],
  })
  await client.idle()
  expect(changed).toHaveBeenCalledOnce()
  expect(client.activity.diagnostics(agent.pubkey, conversation)).toMatchObject({
    requestRegistered: true,
    accepted: 1,
  })
  expect((await client.readMessages(agent.pubkey)).map((m) => m.text)).toEqual(['request'])
})

test('typing ignores redundant stops, refuses self, and clears expired peer streams', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const { client } = fixture()
  // This is a test of the sender state machine. No real encryption or publication for 256 peers.
  const seal = vi.spyOn(wrap, 'sealMessage').mockImplementation((identity, [peer], content) => ({
    message: {
      id: 'typing',
      createdAt: 1,
      conversationId: conversationId([identity.pubkey, peer!]),
      author: identity.pubkey,
      participants: [identity.pubkey, peer!],
      text: '',
      parts: content.parts,
    },
    wraps: [],
  }))
  const recipient = (n: number) => n.toString(16).padStart(64, '0')
  await expect(client.sendHumanTyping(client.pubkey, true)).rejects.toThrow(
    'Typing requires another person',
  )
  expect(await client.sendHumanTyping(recipient(1), false)).toBeUndefined()
  for (let i = 1; i <= 256; i++) await client.sendHumanTyping(recipient(i), true)
  await expect(client.sendHumanTyping(recipient(257), true)).rejects.toThrow(
    'Typing capacity exceeded',
  )
  expect(seal).toHaveBeenCalledTimes(256)
  vi.setSystemTime(Date.now() + HUMAN_TYPING_WINDOW_MS + 2000)
  await client.sendHumanTyping(recipient(257), true)
  await client.sendHumanTyping(recipient(257), false)
  expect(await client.sendHumanTyping(recipient(257), false)).toBeUndefined()
  expect(seal).toHaveBeenCalledTimes(258)
})

test('capabilities and authenticated device controls deduplicate rumor IDs within a bounded window', async () => {
  const { client } = fixture()
  const peer = createIdentity().identity
  const subscribe = vi.spyOn(client.pool, 'subscribe')
  await client.start()
  const inbox = subscribe.mock.calls.find(([filters]) => filters[0]?.kinds?.includes(1059))![1]
  const messages = vi.fn()
  const controls = vi.fn()
  client.on('message', messages)
  client.on('deviceControl', controls)
  const at = Date.now()
  const data = {
    v: 1,
    type: 'list-request',
    sender: peer.pubkey,
    recipient: client.pubkey,
    conversation: conversationId([peer.pubkey, client.pubkey]),
    requestId: randomUUID(),
    at,
    expiresAt: at + 60000,
  }
  const device = wrap.sealMessage(
    peer,
    [client.pubkey],
    { text: '', parts: [{ type: 'x-device-control', data }] },
    { createdAt: Math.floor(at / 1000) },
  )
  const capability = wrap.sealMessage(
    peer,
    [client.pubkey],
    { text: '', parts: [{ type: 'x-agent-capability', data: {} }] },
    { createdAt: Math.floor(at / 1000) },
  )
  // Reuse signed fixtures and simulate the IDs decoded from a large batch of independent rumors.
  let template = device.message
  vi.spyOn(wrap, 'openWrapAs').mockImplementation((_identities, envelope) => ({
    ...template,
    id: envelope.id,
  }))
  function receive(index: number) {
    inbox.onEvent({ ...device.wraps[0]!.event, id: index.toString(16).padStart(64, '0') }, 'mini')
  }
  receive(1)
  receive(1)
  for (let i = 2; i <= 1026; i++) receive(i)
  receive(1)
  await client.idle()
  expect(controls).toHaveBeenCalledTimes(1027)
  template = capability.message
  receive(2000)
  receive(2000)
  for (let i = 2001; i <= 3025; i++) receive(i)
  receive(2000)
  await client.idle()
  expect(messages).toHaveBeenCalledTimes(1027)
  expect(await client.listConversations()).toEqual([])
})

test('profile handling ignores unrelated events and malformed data, and reports sync errors', async () => {
  const relay = new MiniRelay()
  relay.rejectAll = true
  const { client, store } = fixture(relay)
  const errors = vi.fn()
  const profiles = vi.fn()
  const subscribe = vi.spyOn(client.pool, 'subscribe')
  client.on('error', errors)
  client.on('profile', profiles)
  await client.start()
  client.watchProfiles(['not-a-key'])
  expect(subscribe).toHaveBeenCalledTimes(2)
  expect(await store.getMeta('profile.dirty')).not.toBe('false')
  const handlers = subscribe.mock.calls.find(([filters]) => filters[0]?.kinds?.includes(0))![1]
  function signed(content: string) {
    return finalizeEvent({ kind: 0, content, created_at: 1, tags: [] }, client.identity.secretKey)
  }
  const valid = signed('{"name":"test"}')
  // A custom relay adapter can attach metadata that cannot be cloned as wire JSON.
  const cyclic = { ...valid }
  Object.assign(cyclic, { source: cyclic })
  const input: NostrEvent[] = [
    cyclic,
    { ...valid, kind: 1 },
    { ...valid, pubkey: createIdentity().identity.pubkey },
    { ...valid, sig: '0'.repeat(128) },
    { ...valid, tags: null as unknown as string[][] },
    signed('{'),
    signed('[]'),
    signed('null'),
  ]
  profiles.mockClear()
  for (const event of input) handlers.onEvent(event, 'mini')
  await client.idle()
  expect(profiles).not.toHaveBeenCalled()
  expect(errors).not.toHaveBeenCalled()
  vi.spyOn(store, 'setMeta').mockRejectedValueOnce(Error('storage'))
  handlers.onEvent(valid, 'mini')
  await client.idle()
  expect(errors).toHaveBeenCalledWith(Error('storage'))
  vi.spyOn(client, 'ensureMySeed').mockRejectedValueOnce(Error('sync'))
  handlers.onEose!()
  await client.idle()
  expect(errors).toHaveBeenCalledWith(Error('sync'))
})
