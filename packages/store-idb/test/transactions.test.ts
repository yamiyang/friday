import 'fake-indexeddb/auto'
import { describeContactTransactions } from '@friday/core/testing'
import { expect, it } from 'vitest'
import { IdbChatStore } from '../src'

describeContactTransactions('IndexedDB', () => new IdbChatStore(crypto.randomUUID()))

it('propagates a closed database failure before a cancellation listener is installed', async () => {
  const store = new IdbChatStore(crypto.randomUUID())
  await store.close()
  await expect(store.transactContact('alice', 'k', () => undefined)).rejects.toMatchObject({
    name: 'DatabaseClosedError',
  })
})
