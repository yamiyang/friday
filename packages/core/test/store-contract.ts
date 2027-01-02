import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '../src/message'
import type { ChatStore } from '../src/store'

let counter = 0
export function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  counter++
  return {
    id: `id-${String(counter).padStart(6, '0')}`,
    conversationId: 'c1',
    author: 'a'.repeat(64),
    participants: ['a'.repeat(64), 'b'.repeat(64)],
    createdAt: 1000 + counter,
    text: `message ${counter}`,
    ...overrides,
  }
}

/** Shared behavioural contract every ChatStore implementation must satisfy. */
export function describeChatStore(name: string, create: () => Promise<ChatStore>): void {
  describe(`ChatStore contract: ${name}`, () => {
    it('stores meta', async () => {
      const store = await create()
      expect(await store.getMeta('k')).toBeUndefined()
      await store.setMeta('k', 'v1')
      await store.setMeta('k', 'v2')
      expect(await store.getMeta('k')).toBe('v2')
      await store.close()
    })

    it('manages contacts', async () => {
      const store = await create()
      const alice = { pubkey: 'a'.repeat(64), name: 'Alice', relays: ['wss://r'], addedAt: 2 }
      const bob = { pubkey: 'b'.repeat(64), relays: [], addedAt: 1 }
      await store.putContact(alice)
      await store.putContact(bob)
      expect(await store.getContact(alice.pubkey)).toEqual(alice)
      expect(await store.getContact('c'.repeat(64))).toBeUndefined()
      expect(await store.listContacts()).toEqual([bob, alice])
      await store.putContact({ ...bob, name: 'Bob' })
      expect((await store.getContact(bob.pubkey))?.name).toBe('Bob')
      await store.removeContact(bob.pubkey)
      expect(await store.listContacts()).toEqual([alice])
      await store.close()
    })

    it('stores messages idempotently and returns copies', async () => {
      const store = await create()
      const message = makeMessage({ parts: [{ type: 'status', state: 'done' }], replyTo: 'x'.repeat(64) })
      expect(await store.putMessage(message)).toBe(true)
      expect(await store.putMessage({ ...message, text: 'changed' })).toBe(false)
      const loaded = await store.getMessage(message.id)
      expect(loaded).toEqual(message)
      ;(loaded as ChatMessage).text = 'mutated'
      expect((await store.getMessage(message.id))?.text).toBe(message.text)
      expect(await store.getMessage('missing')).toBeUndefined()
      await store.close()
    })

    it('pages messages ascending', async () => {
      const store = await create()
      const ms = [makeMessage(), makeMessage(), makeMessage(), makeMessage({ conversationId: 'c2' })]
      for (const m of [...ms].reverse()) await store.putMessage(m)
      const c1 = ms.slice(0, 3)
      expect(await store.listMessages('c1')).toEqual(c1)
      expect(await store.listMessages('c1', { limit: 2 })).toEqual(c1.slice(1))
      expect(await store.listMessages('c1', { before: c1[2]!.createdAt })).toEqual(c1.slice(0, 2))
      expect(await store.listMessages('c1', { before: c1[2]!.createdAt, limit: 1 })).toEqual([c1[1]])
      expect(await store.listMessages('c1', { limit: 0 })).toEqual([])
      expect(await store.listMessages('nope')).toEqual([])
      await store.close()
    })

    it('filters messages by symmetric session id', async () => {
      const store = await create()
      const first = makeMessage({ sessionId: '11111111-1111-4111-8111-111111111111' })
      const second = makeMessage({ sessionId: '22222222-2222-4222-8222-222222222222' })
      const legacy = makeMessage()
      const third = makeMessage({ sessionId: first.sessionId })
      for (const message of [third, second, first, legacy]) await store.putMessage(message)
      expect(await store.listMessages('c1', { sessionId: first.sessionId })).toEqual([first, third])
      expect(await store.listMessages('c1', { sessionId: first.sessionId, limit: 1 })).toEqual([third])
      expect(await store.listMessages('c1', { sessionId: first.sessionId, before: third.createdAt })).toEqual([first])
      expect(await store.listMessages('c1', { sessionId: second.sessionId })).toEqual([second])
      expect(await store.listMessages('c1', { sessionId: 'missing' })).toEqual([])
      expect(await store.listMessages('c1')).toHaveLength(4)
      expect(await store.listMessages('c1', { limit: 0, sessionId: first.sessionId })).toEqual([])
      await store.close()
    })

    it('orders same-second messages by id', async () => {
      const store = await create()
      const b = makeMessage({ id: 'bbb', createdAt: 5 })
      const a = makeMessage({ id: 'aaa', createdAt: 5 })
      await store.putMessage(b)
      await store.putMessage(a)
      expect((await store.listMessages('c1')).map((m) => m.id)).toEqual(['aaa', 'bbb'])
      await store.close()
    })

    it('lists conversations by recency', async () => {
      const store = await create()
      const old = makeMessage({ conversationId: 'c-old', createdAt: 10 })
      const first = makeMessage({ conversationId: 'c-new', createdAt: 20 })
      const latest = makeMessage({ conversationId: 'c-new', createdAt: 30 })
      const earlier = makeMessage({ conversationId: 'c-new', createdAt: 25 })
      for (const m of [first, old, latest, earlier]) await store.putMessage(m)
      const list = await store.listConversations()
      expect(list.map((c) => c.id)).toEqual(['c-new', 'c-old'])
      expect(list[0]).toEqual({ id: 'c-new', participants: latest.participants, lastMessage: latest })
      await store.close()
    })
  })
}

/** Atomic contact updates are part of every built-in store's recovery path. */
export function describeContactTransactions(name: string, create: () => ChatStore): void {
  const contact = { pubkey: 'a'.repeat(64), name: 'Alice', relays: [], addedAt: 1 }
  const { pubkey } = contact
  describe(name + ' atomic updates', () => {
    it('serializes metadata changes and rolls a failed updater back', async () => {
      const store = create()
      try {
        const increment = (current?: string) => String(Number(current ?? '0') + 1)
        await Promise.all([store.transactMeta!('counter', increment), store.transactMeta!('counter', increment)])
        await expect(store.transactMeta!('counter', () => { throw new Error('rejected') })).rejects.toThrow('rejected')
        expect(await store.getMeta('counter')).toBe('2')
      } finally { await store.close() }
    })

    it('commits a contact and marker as one change, and skips stale writes', async () => {
      const store = create()
      try {
        const saved = await store.transactContact!(pubkey, 'version', () => ({ contact: { ...contact }, metaValue: '1' }),
          { deadline: Date.now() + 10000 })
        expect(saved).toEqual(contact)
        saved!.name = 'Mutated result'
        const unmodified = await store.transactContact!(pubkey, 'version', (current, version) => {
          expect(current).toEqual(contact)
          expect(version).toBe('1')
          current!.name = 'Uncommitted'
          return undefined
        })
        expect(unmodified).toBeUndefined()
        expect(await store.getContact(pubkey)).toEqual(contact)
        await store.transactContact!(pubkey, undefined, (current, version) => {
          expect(version).toBeUndefined()
          return { contact: { ...current!, name: 'New' }, metaValue: 'unused' }
        })
        await store.transactContact!(pubkey, 'version', current => ({ contact: current! }))
        expect(await store.getContact(pubkey)).toMatchObject({ name: 'New' })
        expect(await store.getMeta('version')).toBe('1')
      } finally { await store.close() }
    })

    it('rejects mismatched, expired and cancelled changes without committing either record', async () => {
      const store = create()
      const controller = new AbortController()
      try {
        await expect(store.transactContact!(pubkey, 'v', () => ({ contact: { ...contact, pubkey: 'other' } })))
          .rejects.toThrow('Contact key mismatch')
        await expect(store.transactContact!(pubkey, 'v', () => undefined, { deadline: 0 })).rejects.toThrow()
        await expect(store.transactContact!(pubkey, 'v', () => {
          controller.abort()
          return { contact, metaValue: 'never' }
        }, { signal: controller.signal })).rejects.toThrow()
        expect(await store.getContact(pubkey)).toBeUndefined()
        expect(await store.getMeta('v')).toBeUndefined()
      } finally { await store.close() }
    })
  })
}
