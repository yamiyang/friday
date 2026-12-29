import type { Filter } from 'nostr-tools/filter'
import { finalizeEvent, generateSecretKey, type NostrEvent } from 'nostr-tools/pure'
import { describe, expect, it, vi } from 'vitest'
import { replaceKey, SqliteEventStore } from '../src'

const sk = generateSecretKey()
const make = (kind: number, created_at: number, tags: string[][] = [], content = ''): NostrEvent =>
  finalizeEvent({ kind, created_at, tags, content }, sk)

describe('SqliteEventStore', () => {
  it('saves, dedupes and queries by every filter field', async () => {
    const store = new SqliteEventStore(':memory:')
    const a = make(1, 10, [['p', 'alice'], [], ['x']])
    const b = make(1, 20, [['p', 'bob'], ['t', 'news']])
    const c = make(7, 30)
    for (const e of [a, b, c]) expect(await store.save(e)).toBe('saved')
    expect(await store.save(a)).toBe('duplicate')

    const ids = async (filters: Filter[], max = 100) => (await store.query(filters, max)).map((e) => e.id)
    expect(await ids([{}])).toEqual([c.id, b.id, a.id])
    expect(await ids([{ ids: [a.id] }])).toEqual([a.id])
    expect(await ids([{ authors: [a.pubkey], kinds: [7] }])).toEqual([c.id])
    expect(await ids([{ since: 15, until: 25 }])).toEqual([b.id])
    expect(await ids([{ '#p': ['alice', 'carol'] }])).toEqual([a.id])
    expect(await ids([{ '#t': ['news'], '#p': ['bob'] }])).toEqual([b.id])
    expect(await ids([{ '#x': ['anything'] }])).toEqual([])
    expect(await ids([{ limit: 1 }])).toEqual([c.id])
    expect(await ids([{}], 2)).toEqual([c.id, b.id])
    expect(await ids([{ ids: [a.id] }, { ids: [a.id, b.id] }])).toEqual([b.id, a.id])
    expect(await ids([{ ids: [] }, { kinds: [] }, { '#p': [] }])).toEqual([])
    await store.close()
  })

  it('orders same-second events by id', async () => {
    const store = new SqliteEventStore(':memory:')
    const events = [make(1, 5, [], 'a'), make(1, 5, [], 'b'), make(1, 5, [], 'c')]
    for (const e of events) await store.save(e)
    const sorted = events.map((e) => e.id).sort()
    expect((await store.query([{}], 10)).map((e) => e.id)).toEqual(sorted)
    expect((await store.query([{ ids: [sorted[2]!] }, { ids: [sorted[0]!] }], 10)).map((e) => e.id)).toEqual([
      sorted[0],
      sorted[2],
    ])
    await store.close()
  })

  it('keeps only the newest replaceable / addressable event', async () => {
    const store = new SqliteEventStore(':memory:')
    const v1 = make(0, 10, [], 'v1')
    const v2 = make(0, 20, [], 'v2')
    expect(await store.save(v1)).toBe('saved')
    expect(await store.save(v2)).toBe('saved')
    expect(await store.save(make(0, 15, [], 'old'))).toBe('stale')
    expect((await store.query([{ kinds: [0] }], 10)).map((e) => e.content)).toEqual(['v2'])

    // same timestamp: lowest id wins
    const [x, y] = [make(10002, 50, [], 'x'), make(10002, 50, [], 'y')].sort((p, q) => (p.id < q.id ? -1 : 1)) as [
      NostrEvent,
      NostrEvent,
    ]
    expect(await store.save(y)).toBe('saved')
    expect(await store.save(x)).toBe('saved')
    expect(await store.save(y)).toBe('stale')
    expect((await store.query([{ kinds: [10002] }], 10)).map((e) => e.id)).toEqual([x.id])

    const d1 = make(30078, 1, [['d', 'a']], 'a1')
    const d2 = make(30078, 1, [['d', 'b']], 'b1')
    const noD = make(30078, 1, [], 'none')
    for (const e of [d1, d2, noD]) expect(await store.save(e)).toBe('saved')
    expect(await store.save(make(30078, 2, [['d', 'a']], 'a2'))).toBe('saved')
    expect((await store.query([{ kinds: [30078] }], 10)).map((e) => e.content).sort()).toEqual(['a2', 'b1', 'none'])
    await store.close()
  })

  it('derives replace keys', () => {
    expect(replaceKey(make(1, 1))).toBeNull()
    expect(replaceKey(make(3, 1))).toMatch(/^3:/)
    expect(replaceKey(make(30000, 1, [['d', 'q']]))).toMatch(/:q$/)
  })

  it('rolls back failed writes', async () => {
    const store = new SqliteEventStore(':memory:')
    const original = store.db.prepare.bind(store.db)
    const spy = vi.spyOn(store.db, 'prepare').mockImplementation((sql: string) => {
      if (sql.startsWith('INSERT INTO tags')) throw new Error('boom')
      return original(sql)
    })
    await expect(store.save(make(1, 1, [['p', 'x']]))).rejects.toThrow('boom')
    spy.mockRestore()
    expect(await store.query([{}], 10)).toEqual([])
    await store.close()
  })
})
