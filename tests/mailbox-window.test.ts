import { test, expect, vi } from 'vitest'
import { createIdentity, openMailbox, sealMessage } from '../packages/core/src/index'
import { SqliteEventStore, startRelay } from '../apps/relay/src/index'

vi.mock('../packages/core/src/pool', async (original) => ({
  ...(await original<typeof import('../packages/core/src/pool')>()),
  SEEN_CACHE_SIZE: 2,
}))

test('a one-event window makes progress at the same timestamp and older IDs leave the live cache', async () => {
  const records = new SqliteEventStore(':memory:')
  const alice = createIdentity().identity
  const bob = createIdentity().identity
  const relay = await startRelay({ host: '127.0.0.1', port: 0, store: records, maxLimit: 1 })
  for (let n = 0; n < 4; n++) {
    const { wraps } = sealMessage(
      alice,
      [bob.pubkey],
      { text: 'event ' + n },
      { createdAt: 100 + n },
    )
    await records.save(wraps[0]!.event)
  }
  const seen: string[] = []
  const box = openMailbox({
    identity: bob,
    relay: relay.url,
    pageSize: 1,
    since: 0,
    receive: (m) => seen.push(m.text),
  })
  try {
    await vi.waitFor(() => expect(seen).toEqual(['event 0', 'event 1', 'event 2', 'event 3']), {
      timeout: 3500,
    })
  } finally {
    box.close()
    await relay.close()
    await records.close()
  }
})
