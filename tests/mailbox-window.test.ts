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

test.each([true, false])(
  'same-second encrypted pages advance by ID with cursor support %s',
  async (supports) => {
    const records = new SqliteEventStore(':memory:')
    const alice = createIdentity().identity
    const bob = createIdentity().identity
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1800000000000)
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    try {
      for (let i = 0; i < 5; i++) {
        if (i === 4) random.mockReturnValue(0.5)
        const { wraps } = sealMessage(
          alice,
          [bob.pubkey],
          { text: 'item ' + i },
          { createdAt: 100 + i },
        )
        await records.save(wraps[0]!.event)
      }
    } finally {
      clock.mockRestore()
      random.mockRestore()
    }
    if (!supports) {
      const query = records.query.bind(records)
      records.query = (filters, limit) =>
        query(
          filters.map((f) => {
            const { fridayAfter, ...rest } = f as typeof f & { fridayAfter?: string }
            return rest
          }),
          limit,
        )
    }
    const relay = await startRelay({ host: '127.0.0.1', port: 0, store: records, maxLimit: 2 })
    const seen: string[] = []
    const box = openMailbox({
      identity: bob,
      relay: relay.url,
      pageSize: 2,
      since: 0,
      receive: (m) => seen.push(m.text),
    })
    try {
      await vi.waitFor(() => expect(seen).toContain('item 4'))
      expect(seen).toHaveLength(supports ? 5 : 3)
      expect(new Set(seen).size).toBe(seen.length)
    } finally {
      box.close()
      await relay.close()
      await records.close()
    }
  },
)
