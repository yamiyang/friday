import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  buildRumor,
  createGroup,
  createIdentity,
  FridayClient,
  GROUPS_KEY,
  MemoryChatStore,
  openWrap,
  openWrapAs,
  rumorToMessage,
  sealGroupMessage,
  sealMessage,
  type ChatMessage,
} from '../src'
import { MiniRelay } from './helpers'

const alice = createIdentity().identity
const bob = createIdentity().identity
const session = { id: randomUUID(), name: '旅行' }

function rumorWith(tags: string[][]) {
  return {
    id: 'a'.repeat(64),
    pubkey: alice.pubkey,
    created_at: 10,
    kind: 14,
    tags: [['p', bob.pubkey], ...tags],
    content: 'hello',
  }
}

describe('encrypted session tags', () => {
  it('round-trips sessionId and sessionName through direct and group wraps', () => {
    const rumor = buildRumor(alice.pubkey, [bob.pubkey], { text: 'hi' }, {
      createdAt: 10,
      sessionId: session.id,
      sessionName: '  旅行  ',
    })
    expect(rumorToMessage(rumor as never)).toMatchObject({
      sessionId: session.id,
      sessionName: '旅行',
    })
    const direct = sealMessage(alice, [bob.pubkey], { text: 'hi' }, { createdAt: 10, session })
    expect(openWrap(bob, direct.wraps[0]!.event)).toMatchObject({
      sessionId: session.id,
      sessionName: '旅行',
    })
    const group = createGroup()
    const sealed = sealGroupMessage(alice, group.pubkey, 'Alice', { text: 'group' }, {
      createdAt: 11,
      session,
    })
    expect(openWrapAs([{ secretKey: group.secretKey, group: group.pubkey }], sealed.wraps[0]!.event)).toMatchObject({
      sessionId: session.id,
      sessionName: '旅行',
    })
    const emptyName = buildRumor(alice.pubkey, [bob.pubkey], { text: 'hi' }, {
      createdAt: 10,
      sessionId: session.id,
      sessionName: '   ',
    })
    expect(rumorToMessage(emptyName as never)).not.toHaveProperty('sessionName')
  })

  it('rejects malformed session options and tags', () => {
    expect(() =>
      buildRumor(alice.pubkey, [bob.pubkey], { text: 'x' }, { createdAt: 1, sessionId: 'default' }),
    ).toThrow('INVALID_SESSION')
    expect(() =>
      buildRumor(alice.pubkey, [bob.pubkey], { text: 'x' }, {
        createdAt: 1,
        sessionId: session.id,
        sessionName: 'x'.repeat(81),
      }),
    ).toThrow('INVALID_SESSION')
    const valid = ['friday-session', JSON.stringify({ id: session.id, name: 'topic' })]
    expect(rumorToMessage(rumorWith([valid, valid]) as never)).toBeNull()
    for (const tag of [
      'not json',
      '[]',
      'null',
      JSON.stringify({ id: session.id, extra: 1 }),
      JSON.stringify({ id: 'bad' }),
      JSON.stringify({ id: session.id, name: 1 }),
      JSON.stringify({ id: session.id, name: 'x'.repeat(81) }),
    ])
      expect(rumorToMessage(rumorWith([['friday-session', tag]]) as never)).toBeNull()
    expect(rumorToMessage(rumorWith([valid]) as never)).toMatchObject({ sessionId: session.id, sessionName: 'topic' })
  })

  it('sends session tags through client.send for direct and group conversations', async () => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    const group = createGroup()
    await store.setMeta(GROUPS_KEY, JSON.stringify([{ id: group.pubkey, name: '已有群', nsec: group.nsec }]))
    const client = new FridayClient({
      identity: alice,
      store,
      relays: ['wss://mini'],
      createSocket: relay.factory,
      now: () => 100,
    })
    const bobClient = new FridayClient({
      identity: bob,
      store: new MemoryChatStore(),
      relays: ['wss://mini'],
      createSocket: relay.factory,
      now: () => 101,
    })
    try {
      await client.start()
      await bobClient.start()
      await bobClient.addContact(alice.npub, 'Alice')
      const received = new Promise<ChatMessage>((resolve) => {
        const off = bobClient.on('message', (message) => {
          if (message.author === alice.pubkey) {
            off()
            resolve(message)
          }
        })
      })
      const sent = await client.send(bob.pubkey, 'hello', { session })
      expect(sent.message).toMatchObject({ sessionId: session.id, sessionName: session.name })
      expect(await received).toMatchObject({ sessionId: session.id, sessionName: session.name })
      const groupSent = await client.send(group.pubkey, 'group hello', { session })
      expect(groupSent.message).toMatchObject({
        group: group.pubkey,
        sessionId: session.id,
        sessionName: session.name,
      })
    } finally {
      client.stop()
      bobClient.stop()
    }
  })
})
