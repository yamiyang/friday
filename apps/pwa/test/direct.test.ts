import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  chatInviteLink,
  consentRequest,
  createIdentity,
  finalizeEvent,
  importIdentity,
  openMailbox,
  parseChatInvite,
  readAnswer,
  sealMessage,
  shortKey,
  verifyConsent,
} from '@friday/core'
import { SqliteEventStore, startRelay, type RunningRelay } from '@friday/relay'
import { createDirect, restoreIdentity, type Direct, type DirectState } from '../src/direct'

const devices = new Set<Direct>()
let relay: RunningRelay
let records: SqliteEventStore

function newStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }
}

function device(storage = newStorage()) {
  vi.stubGlobal('localStorage', storage)
  const client = createDirect()
  devices.add(client)
  return client
}

beforeEach(async () => {
  records = new SqliteEventStore(':memory:')
  relay = await startRelay({ host: '127.0.0.1', port: 0, store: records })
  vi.stubGlobal('location', new URL(relay.url.replace('ws:', 'http:')))
  vi.stubEnv('VITE_FRIDAY_RELAY', '')
})

afterEach(async () => {
  for (const client of devices) client.stop()
  devices.clear()
  await relay.close()
  await records.close()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps a stable local recovery phrase and never puts the private key in the invite', async () => {
  const storage = newStorage()
  const alice = device(storage)
  expect(alice.name).toBeTruthy()
  expect(alice.backup().split(' ')).toHaveLength(12)
  expect(Object.keys(alice.identity).sort()).toEqual(['npub', 'pubkey'])
  await alice.setName(' Alice 王 ')
  expect(alice.invite()).toMatch(/^http:\/\/127.0.0.1:\d+\/#\/add\?u=nprofile/)
  expect(parseChatInvite(alice.invite())).toEqual({
    inviter: { pubkey: alice.identity.pubkey, relays: [] },
    name: 'Alice 王',
  })
  expect(alice.invite()).not.toContain(alice.backup())
  const reloaded = device(storage)
  expect(reloaded.identity).toEqual(alice.identity)
  expect(reloaded.name).toBe('Alice 王')
  await expect(reloaded.setName('  ')).rejects.toThrow()
  expect(() => restoreIdentity('bad phrase')).toThrow()
  expect(() => restoreIdentity(alice.identity.pubkey)).toThrow()
  expect(device(storage).backup()).toEqual(alice.backup())

  const bob = createIdentity()
  restoreIdentity(bob.identity.nsec)
  const imported = device(storage)
  expect(imported.backup()).toEqual(bob.identity.nsec)
  expect(imported.name).not.toBe(alice.name)
  restoreIdentity('  ' + alice.backup().toUpperCase() + '\n')
  expect(device(storage).identity).toEqual(alice.identity)
  expect(device(storage).name).toBe('Alice 王')
})

it('uses only the configured relay even with an untrusted invite and rejects invalid contacts', async () => {
  vi.stubEnv('VITE_FRIDAY_RELAY', relay.url + '/relay')
  vi.stubGlobal('location', new URL('https://example.invalid'))
  const alice = device()
  const { pubkey } = createIdentity().identity
  let state: DirectState
  await alice.start((value) => {
    state = value
  })
  const link = chatInviteLink(location.origin, pubkey, 'Malicious name', [
    'wss://untrusted.invalid/',
  ])
  expect(await alice.add(link, ' Bob ')).toBe(pubkey)
  await vi.waitFor(() =>
    expect(state.peers).toMatchObject([{ pubkey, name: 'Bob', unread: 0, messages: [] }]),
  )
  expect(relay.connections).toBe(1)
  await alice.add(link)
  await alice.add(createIdentity().identity.npub)
  await vi.waitFor(() => expect(state.peers).toHaveLength(2))
  expect(state!.peers.find((peer) => peer.pubkey === pubkey)?.name).toBe('Bob')
  await expect(alice.add(alice.identity.npub)).rejects.toThrow()
  await expect(alice.add('input-with-a-secret')).rejects.toThrow(/^Invalid/)
  await expect(alice.send(pubkey, ' ')).rejects.toThrow()
  await alice.read(pubkey)
  await alice.read('unknown')
})

it('exchanges genuine encrypted DMs, accepts requests, tracks reads and deduplicates on restart', async () => {
  const alice = device()
  const bobStorage = newStorage()
  const bob = device(bobStorage)
  const a = alice.identity.pubkey
  const b = bob.identity.pubkey
  let left: DirectState
  let right: DirectState
  await alice.setName('Alice')
  await bob.setName('Bob')
  await Promise.all([
    alice.start((state) => {
      left = state
    }),
    bob.start((state) => {
      right = state
    }),
  ])
  expect(await alice.add(bob.invite())).toBe(b)
  const text = 'A secret in transit 你好'
  await alice.send(b, text)
  await vi.waitFor(() => {
    expect(left).toMatchObject({
      connected: true,
      peers: [{ name: 'Bob', unread: 0, messages: [{ mine: true, text, pending: false }] }],
    })
    expect(right).toMatchObject({
      connected: true,
      peers: [
        {
          pubkey: a,
          request: true,
          unread: 1,
          name: shortKey(a),
          messages: [{ mine: false, text }],
        },
      ],
    })
  })
  const messages = right!.peers[0]!.messages
  expect(messages[0]!.time).toBeGreaterThan(Date.now() - 30_000)
  expect(messages[0]!.id).toBe(left!.peers[0]!.messages[0]!.id)
  const wire = await records.query([{}], 100)
  expect(wire.map((event) => event.kind)).toEqual([1059, 1059])
  for (const secret of [text, alice.backup(), bob.backup()]) {
    expect(JSON.stringify(wire)).not.toContain(secret)
  }
  await expect(bob.send(a, 'premature reply')).rejects.toThrow()
  await bob.read(a)
  await bob.add(alice.identity.npub)
  await bob.send(a, 'Thanks!', messages[0]!.id)
  await vi.waitFor(() => expect(left.peers[0]).toMatchObject({ unread: 1 }))
  expect(left!.peers[0]!.messages.some((m) => m.replyTo === messages[0]!.id)).toBe(true)
  bob.stop()
  await vi.waitFor(() => expect(relay.connections).toBe(1))
  const fresh = device(bobStorage)
  await fresh.start((value) => {
    right = value
  })
  await vi.waitFor(() => {
    expect(right.peers[0]).toMatchObject({ request: false, unread: 0 })
    expect(right.peers[0]!.messages).toHaveLength(2)
  })
  await alice.send(b, 'Are you there?')
  await vi.waitFor(() => expect(right.peers[0]!.unread).toBe(1))
})

it('restores encrypted relay history on another device without sharing its local address book', async () => {
  const alice = device()
  const bob = device()
  await alice.start(vi.fn())
  await alice.add(bob.identity.npub)
  await alice.send(bob.identity.pubkey, 'Offline delivery')
  const freshStorage = newStorage()
  vi.stubGlobal('localStorage', freshStorage)
  restoreIdentity(bob.backup())
  const restored = device(freshStorage)
  let state: DirectState
  await restored.start((next) => {
    state = next
  })
  await vi.waitFor(() =>
    expect(state.peers).toMatchObject([
      { request: true, messages: [{ text: 'Offline delivery' }] },
    ]),
  )
})

it('does not reconnect after unmount and can mount again on the same instance', async () => {
  const alice = device()
  const listener = vi.fn()
  const first = alice.start(listener)
  alice.stop()
  await first
  expect(listener).not.toHaveBeenCalled()
  await alice.start(listener)
  const board = { data: {}, cards: [] }
  await vi.waitFor(() =>
    expect(listener).toHaveBeenCalledWith({ connected: true, peers: [], board }),
  )
  alice.stop()
  await vi.waitFor(() => expect(relay.connections).toBe(0))
})

it('refuses non-WebSocket endpoints and refuses contact writes outside a running session', async () => {
  vi.stubEnv('VITE_FRIDAY_RELAY', 'https://example.invalid')
  expect(() => device()).toThrow('Invalid Friday relay URL')
  vi.stubEnv('VITE_FRIDAY_RELAY', 'ws://secret@example.invalid')
  expect(() => device()).toThrow('Invalid Friday relay URL')
  vi.stubEnv('VITE_FRIDAY_RELAY', '')
  const alice = device()
  await expect(alice.add(createIdentity().identity.npub)).rejects.toThrow('not running')
})

it('never flattens a multi-recipient rumor into a private conversation', async () => {
  const alice = device()
  const bob = createIdentity().identity
  const other = createIdentity().identity
  const createdAt = Math.floor(Date.now() / 1000)
  for (const targets of [[alice.identity.pubkey, other.pubkey], [alice.identity.pubkey]]) {
    const { wraps } = sealMessage(
      bob,
      targets,
      { text: targets.length === 1 ? 'For Alice' : 'For everyone' },
      { createdAt },
    )
    for (const wrap of wraps) await records.save(wrap.event)
  }
  let state: DirectState
  await alice.start((next) => {
    state = next
  })
  await vi.waitFor(() =>
    expect(state.peers).toMatchObject([{ pubkey: bob.pubkey, messages: [{ text: 'For Alice' }] }]),
  )
})

it('keeps a named-session fallback when an incoming session has no name', async () => {
  const alice = device()
  const bob = createIdentity().identity
  const createdAt = Math.floor(Date.now() / 1000)
  const topic = crypto.randomUUID()
  const { wraps } = sealMessage(
    bob,
    [alice.identity.pubkey],
    { text: 'unnamed session' },
    { createdAt, session: { id: topic } },
  )
  for (const wrap of wraps) await records.save(wrap.event)
  let state!: DirectState
  await alice.start((next) => {
    state = next
  })
  await vi.waitFor(() =>
    expect(state.peers).toMatchObject([
      { pubkey: bob.pubkey, messages: [{ text: 'unnamed session', sessionId: topic }] },
    ]),
  )
})

it('keeps a failed send pending until both encrypted copies are accepted on restart', async () => {
  const alice = device()
  const bob = device()
  let state: DirectState
  await alice.start((value) => {
    state = value
  })
  await alice.add(bob.identity.npub)
  const outage = vi.spyOn(records, 'save').mockRejectedValue(new Error('relay disk unavailable'))
  await alice.send(bob.identity.pubkey, 'Remember this')
  await vi.waitFor(() => expect(state.peers[0]?.messages).toMatchObject([{ pending: true }]))
  expect(await records.query([{}], 100)).toEqual([])
  alice.stop()
  outage.mockRestore()
  await alice.start((value) => {
    state = value
  })
  await vi.waitFor(() => expect(state.peers[0]?.messages).toMatchObject([{ pending: false }]))
  expect(await records.query([{}], 100)).toHaveLength(2)
})

it('uses the original encrypted draft with a separate namespace per recipient', () => {
  const storage = newStorage()
  const me = device(storage),
    peer = createIdentity().identity.pubkey
  const d = me.draft(peer)
  d.write('private input')
  expect(storage.getItem(d.key)).not.toContain('private input')
  expect(device(storage).draft(peer).read().text).toBe('private input')
  expect(me.draft('agent').read().text).toBe('')
})

it('shows a consent request from a contact and answers it once with this identity', async () => {
  const alice = device()
  const river = createIdentity().identity
  const answers: ReturnType<typeof readAnswer>[] = []
  const box = openMailbox({
    identity: river,
    relay: relay.url,
    since: 0,
    receive: (message) => void answers.push(readAnswer(message)),
  })
  const request = (id: string, expiresAt = Date.now() + 60000) =>
    JSON.stringify({
      type: 'friday-body-consent@1',
      id,
      bodyId: 'local',
      grantId: 'grant',
      tenant: 'local',
      workspace: 'self',
      principal: 'River',
      session: 'session',
      action: { name: 'sandbox.exec', args: { command: 'ls' } },
      expiresAt,
    })
  let state: DirectState
  await alice.start((next) => {
    state = next
  })
  await alice.add(river.npub, 'River')
  const ask = (challenge: string) =>
    box.send(alice.identity.pubkey, consentRequest(challenge, [river.pubkey])).sent
  const find = (id: string) =>
    state.peers[0]!.messages.find((message) => message.consent?.details.id === id)
  await ask(request('yes'))
  await vi.waitFor(() => expect(find('yes')).toBeDefined(), { timeout: 10000 })
  expect(find('yes')!.consent).toMatchObject({ path: [river.pubkey], allowed: undefined })
  await alice.decide(river.pubkey, find('yes')!.id, true)
  await vi.waitFor(() => expect(find('yes')!.consent!.allowed).toBe(true), { timeout: 10000 })
  await vi.waitFor(() => expect(answers).toHaveLength(1), { timeout: 10000 })
  const { signature } = answers[0]!
  expect(
    verifyConsent(
      alice.identity.pubkey,
      request('yes', find('yes')!.consent!.details.expiresAt),
      signature!,
    ),
  ).toBe(true)
  await expect(alice.decide(river.pubkey, find('yes')!.id, false)).rejects.toThrow('closed')

  await ask(request('no'))
  await vi.waitFor(() => expect(find('no')).toBeDefined(), { timeout: 10000 })
  await alice.decide(river.pubkey, find('no')!.id, false)
  await vi.waitFor(() => expect(answers[1]).toEqual({}), { timeout: 10000 })
  await vi.waitFor(() => expect(find('no')!.consent!.allowed).toBe(false), { timeout: 10000 })

  await ask(request('late', Date.now() - 1))
  await vi.waitFor(() => expect(find('late')).toBeDefined(), { timeout: 10000 })
  await expect(alice.decide(river.pubkey, find('late')!.id, true)).rejects.toThrow('closed')
  await expect(alice.decide(river.pubkey, 'missing', true)).rejects.toThrow('closed')
  await expect(alice.decide('missing', 'missing', true)).rejects.toThrow('closed')
  box.close()
})

it('meets other people at the relay that the server names', async () => {
  vi.stubGlobal('location', new URL('http://127.0.0.1:1'))
  const querySelector = vi.fn(() => ({ content: relay.url }))
  vi.stubGlobal('document', { querySelector })
  let state: DirectState
  await device().start((next) => {
    state = next
  })
  await vi.waitFor(() => expect(state.connected).toBe(true), { timeout: 10000 })
  expect(querySelector).toHaveBeenCalledWith('meta[name="friday-relay"]')
})

it('shows a public board to contacts and a separate encrypted one in a single conversation', async () => {
  const [alice, bob, eve] = [device(), device(), device()]
  const states = new Map<Direct, DirectState>()
  await expect(alice.show({ data: {}, cards: [] })).rejects.toThrow('not running')
  for (const client of [alice, bob, eve])
    await client.start((state) => {
      states.set(client, state)
    })
  const seen = (viewer: Direct, author: Direct) =>
    states.get(viewer)?.peers.find((peer) => peer.pubkey === author.identity.pubkey)?.boards
  const a = alice.identity.pubkey
  const b = bob.identity.pubkey
  const card = {
    slot: 'composer.top' as const,
    ui: { type: 'text' as const, text: '{{session.memo}}' },
  }
  const open = { data: { status: 'at work' }, cards: [] }
  const secret = { data: { memo: 'only for Bob' }, cards: [card] }
  await alice.show(open)
  await bob.add(alice.invite())
  await eve.add(alice.invite())
  await alice.add(bob.invite())
  await alice.show(secret, b)
  // The public board was stored before Bob knew Alice. The session board arrives live.
  await vi.waitFor(() => {
    expect(seen(bob, alice)).toEqual({
      public: open,
      session: secret,
      mine: { data: {}, cards: [] },
    })
    expect(seen(eve, alice)).toMatchObject({ public: open, session: { data: {}, cards: [] } })
    expect(states.get(alice)?.board).toEqual(open)
    expect(seen(alice, bob)?.mine).toEqual(secret)
  })
  // Updates within one second replace each other, and the relay keeps only the last.
  for (const status of ['1', '2', '3']) await alice.show({ ...open, data: { status } })
  await vi.waitFor(() => expect(seen(bob, alice)?.public.data).toEqual({ status: '3' }))
  expect(seen(bob, alice)?.session).toEqual(secret)
  const stored = await records.query([{ kinds: [30078] }], 100)
  expect(stored).toHaveLength(2)
  expect(JSON.stringify(stored)).not.toContain('only for Bob')
  expect(JSON.stringify(stored)).not.toContain(b)

  // Contacts choose what they send. Unreadable boards change nothing.
  await expect(alice.show({ data: {}, cards: [{ bad: true }] } as never)).rejects.toThrow('Invalid')
  const forged = createIdentity().identity
  const later = Math.floor(Date.now() / 1000) + 30
  const secretKey = importIdentity(alice.backup()).secretKey
  for (const [content, tag] of [
    ['{', 'friday.board.v1'],
    ['{"data":1}', 'friday.board.v1'],
    ['{"data":{},"cards":[]}', 'other'],
  ])
    await publishRaw(
      finalizeEvent(
        { kind: 30078, created_at: later, content: content!, tags: [['d', tag!]] },
        secretKey,
      ),
    )
  await publishRaw(
    finalizeEvent({ kind: 30078, created_at: later, content: '{}', tags: [] }, forged.secretKey),
  )
  await alice.send(b, 'after')
  await vi.waitFor(() => expect(states.get(bob)?.peers[0]?.messages).toHaveLength(1))
  expect(seen(bob, alice)?.public.data).toEqual({ status: '3' })
  await relay.close()
  await expect(alice.show(open)).rejects.toThrow('not accepted')
  relay = await startRelay({ host: '127.0.0.1', port: 0, store: records })
}, 30_000)

async function publishRaw(event: object) {
  const { WebSocket } = await import('ws')
  const socket = new WebSocket(relay.url + '/relay')
  await new Promise((resolve) => socket.once('open', resolve))
  socket.send(JSON.stringify(['EVENT', event]))
  await vi.waitFor(async () => expect(socket.bufferedAmount).toBe(0))
  await new Promise((resolve) => setTimeout(resolve, 100))
  socket.close()
}

it('sends and lists encrypted image parts without losing the text fallback', async () => {
  const alice = device()
  const bob = device()
  const a = alice.identity.pubkey
  const b = bob.identity.pubkey
  let left: DirectState
  let right: DirectState
  await Promise.all([
    alice.start((state) => {
      left = state
    }),
    bob.start((state) => {
      right = state
    }),
  ])
  await alice.add(bob.invite())
  await bob.add(alice.invite())
  const image = {
    type: 'x-image' as const,
    id: '11111111-1111-4111-8111-111111111111',
    key: 'a'.repeat(43),
    iv: 'b'.repeat(16),
    mime: 'image/jpeg' as const,
    width: 320,
    height: 240,
  }
  await alice.send(b, '', undefined, [image])
  await vi.waitFor(() => {
    expect(left!.peers[0]!.messages[0]).toMatchObject({ text: '[图片]', parts: [image] })
    expect(right!.peers[0]!.messages[0]).toMatchObject({ text: '[图片]', parts: [image] })
  })
  await alice.send(b, 'caption', undefined, [image])
  await vi.waitFor(() => expect(right!.peers[0]!.messages[1]).toMatchObject({ text: 'caption', parts: [image] }))
})

it('keeps multiple sessions per peer and maps replies to the session of the message they answer', async () => {
  const storage = newStorage()
  const alice = device(storage)
  const bob = device()
  let state!: DirectState
  let bobState!: DirectState
  await alice.start((value) => {
    state = value
  })
  await alice.add(bob.identity.pubkey)
  await vi.waitFor(() => expect(state.peers).toHaveLength(1))
  const first = await alice.send(bob.identity.pubkey, 'default topic')
  const topic = alice.newSession(bob.identity.pubkey, ' 旅行 ')
  await vi.waitFor(() =>
    expect(state.peers[0]!.sessions).toContainEqual(
      expect.objectContaining({ id: topic, title: '旅行' }),
    ),
  )
  const second = await alice.send(bob.identity.pubkey, 'travel topic', undefined, undefined, topic)
  const fresh = crypto.randomUUID()
  const third = await alice.send(bob.identity.pubkey, 'unlisted topic', undefined, undefined, fresh)
  await vi.waitFor(() => expect(state.peers[0]!.messages).toHaveLength(3))
  expect(state.peers[0]!.sessions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'default', unread: expect.any(Number) }),
      expect.objectContaining({ id: fresh, title: '新会话' }),
    ]),
  )
  expect(state.peers[0]!.messages.find((m) => m.id === first)?.session).toBe('default')
  expect(state.peers[0]!.messages.find((m) => m.id === second)?.session).toBe(topic)
  expect(state.peers[0]!.messages.find((m) => m.id === third)?.session).toBe(fresh)

  await bob.start((value) => {
    bobState = value
  })
  await bob.add(alice.identity.npub)
  await vi.waitFor(() => expect(bobState.peers[0]?.messages).toHaveLength(3))
  const received = bobState.peers[0]!.messages.find((m) => m.text === 'default topic')!
  await bob.send(alice.identity.pubkey, 'reply default', received.id)
  await vi.waitFor(() => expect(state.peers[0]!.messages).toHaveLength(4))
  expect(state.peers[0]!.messages.find((m) => m.text === 'reply default')?.session).toBe('default')
  const travel = bobState.peers[0]!.messages.find((m) => m.text === 'travel topic')!
  await bob.send(alice.identity.pubkey, 'reply travel', travel.id)
  await vi.waitFor(() => expect(state.peers[0]!.messages).toHaveLength(5))
  expect(state.peers[0]!.messages.find((m) => m.text === 'reply travel')?.session).toBe(topic)

  const key = 'friday.chat.direct.sessions.v1:' + alice.identity.pubkey
  expect(alice.newSession('c'.repeat(64))).toBeTruthy()
  storage.setItem(key, '{bad')
  expect(alice.newSession(bob.identity.pubkey)).toBeTruthy()
  storage.setItem(key, '[]')
  expect(alice.newSession(bob.identity.pubkey)).toBeTruthy()
})

it('shares symmetric session ids and names across both peers, including rename and legacy fallback', async () => {
  const alice = device()
  const bob = device()
  let aliceState!: DirectState
  let bobState!: DirectState
  await alice.start((value) => {
    aliceState = value
  })
  await bob.start((value) => {
    bobState = value
  })
  await alice.add(bob.identity.npub, 'Bob')
  await bob.add(alice.identity.npub, 'Alice')
  await vi.waitFor(() => expect(aliceState.peers).toHaveLength(1))
  await vi.waitFor(() => expect(bobState.peers).toHaveLength(1))
  const topic = alice.newSession(bob.identity.pubkey, ' 旅行 ')
  const first = await alice.send(bob.identity.pubkey, 'first', undefined, undefined, topic)
  await vi.waitFor(() =>
    expect(bobState.peers[0]!.sessions).toContainEqual(
      expect.objectContaining({ id: topic, title: '旅行' }),
    ),
  )
  expect(bobState.peers[0]!.messages.find((m) => m.id === first)).toMatchObject({
    session: topic,
    sessionId: topic,
    sessionName: '旅行',
  })
  const reply = await bob.send(alice.identity.pubkey, 'reply', first, undefined, topic)
  await vi.waitFor(() =>
    expect(aliceState.peers[0]!.messages.find((m) => m.id === reply)?.session).toBe(topic),
  )
  alice.renameSession(bob.identity.pubkey, topic, '新名字')
  await vi.waitFor(() =>
    expect(aliceState.peers[0]!.sessions).toContainEqual(
      expect.objectContaining({ id: topic, title: '新名字' }),
    ),
  )
  const renamed = await alice.send(bob.identity.pubkey, 'renamed', undefined, undefined, topic)
  await vi.waitFor(() =>
    expect(bobState.peers[0]!.sessions).toContainEqual(
      expect.objectContaining({ id: topic, title: '新名字' }),
    ),
  )
  const replyAgain = await bob.send(alice.identity.pubkey, 'reply again', renamed, undefined, topic)
  await vi.waitFor(() =>
    expect(aliceState.peers[0]!.messages.find((m) => m.id === replyAgain)?.session).toBe(topic),
  )
  expect(bobState.peers[0]!.sessions!.filter((session) => session.id === topic)).toHaveLength(1)

  const legacy = await alice.send(bob.identity.pubkey, 'legacy default')
  await vi.waitFor(() =>
    expect(bobState.peers[0]!.messages.find((m) => m.id === legacy)?.session).toBe('default'),
  )
  const fallback = await bob.send(alice.identity.pubkey, 'replyTo fallback', first)
  await vi.waitFor(() =>
    expect(aliceState.peers[0]!.messages.find((m) => m.id === fallback)?.session).toBe(topic),
  )

  bob.renameSession(alice.identity.pubkey, crypto.randomUUID(), '新主题')
  expect(() => bob.renameSession(alice.identity.pubkey, topic, '   ')).toThrow(
    'Name cannot be empty',
  )
  const carol = device()
  const fresh = crypto.randomUUID()
  carol.renameSession(bob.identity.pubkey, fresh, ' 新的书 ')
  expect(() => carol.renameSession(bob.identity.pubkey, fresh, '再次')).not.toThrow()
})
