import 'fake-indexeddb/auto'
import { describeChatStore } from '@friday/core/testing'
import { describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { IdbChatStore } from '../src'

let n = 0
describeChatStore('indexeddb', async () => new IdbChatStore(`friday-test-${++n}`))

describe('IdbChatStore', () => {
  it('persists across reopen', async () => {
    const first = new IdbChatStore('persist')
    await first.setMeta('k', 'v')
    await first.close()
    const second = new IdbChatStore('persist')
    expect(await second.getMeta('k')).toBe('v')
    await second.close()
  })
})


it('upgrades version 1 databases and queries session ids independently', async () => {
  const name = 'upgrade-sessions'
  const old = new Dexie(name)
  old.version(1).stores({
    meta: 'key',
    contacts: 'pubkey, addedAt',
    messages: 'id, [conversationId+createdAt+id]',
    conversations: 'id',
  })
  const legacy = {
    id: 'legacy',
    conversationId: 'c1',
    author: 'a'.repeat(64),
    participants: ['a'.repeat(64), 'b'.repeat(64)],
    createdAt: 10,
    text: 'old',
  }
  await old.table('messages').put(legacy)
  old.close()
  const store = new IdbChatStore(name)
  expect(await store.listMessages('c1')).toEqual([legacy])
  const sessionId = '11111111-1111-4111-8111-111111111111'
  expect(await store.listMessages('c1', { sessionId })).toEqual([])
  const fresh = { ...legacy, id: 'fresh', createdAt: 20, text: 'new', sessionId }
  expect(await store.putMessage(fresh)).toBe(true)
  expect(await store.listMessages('c1', { sessionId })).toEqual([fresh])
  expect(await store.listMessages('c1', { sessionId, before: fresh.createdAt })).toEqual([])
  expect(await store.listMessages('c1')).toEqual([legacy, fresh])
  await store.close()
})
