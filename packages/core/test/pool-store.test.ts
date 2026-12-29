import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { describe, expect, it, vi } from 'vitest'
import { MemoryChatStore, RelayPool, SEEN_CACHE_SIZE } from '../src'
import { describeChatStore } from './store-contract'
import { fakeFactory } from './helpers'

describeChatStore('memory', async () => new MemoryChatStore())

const sk = generateSecretKey()
const ev = (n: number) => finalizeEvent({ kind: 1, content: String(n), tags: [], created_at: n }, sk)

describe('RelayPool', () => {
  it('dedupes events across relays and fires EOSE once all relays finish', () => {
    const { factory, sockets } = fakeFactory()
    const pool = new RelayPool(['wss://a', 'wss://b', 'wss://a'], { createSocket: factory })
    expect(pool.relays.map((r) => r.url)).toEqual(['wss://a', 'wss://b'])
    const onEvent = vi.fn()
    const onEose = vi.fn()
    const sub = pool.subscribe([{}], { onEvent, onEose })
    pool.connect()
    for (const s of sockets) s.open()
    const [a, b] = sockets as [(typeof sockets)[0], (typeof sockets)[0]]
    a.receive(['EVENT', 's1', ev(1)])
    b.receive(['EVENT', 's1', ev(1)])
    b.receive(['EVENT', 's1', ev(2)])
    expect(onEvent.mock.calls.map((c) => [c[0].content, c[1]])).toEqual([
      ['1', 'wss://a'],
      ['2', 'wss://b'],
    ])
    a.receive(['EOSE', 's1'])
    expect(onEose).not.toHaveBeenCalled()
    b.receive(['CLOSED', 's1', 'error'])
    expect(onEose).toHaveBeenCalledTimes(1)
    sub.close()
    expect(a.last()).toEqual(['CLOSE', 's1'])
    pool.close()
    expect(a.closed && b.closed).toBe(true)
  })

  it('evicts the oldest ids beyond the cache size', () => {
    const { factory, sockets } = fakeFactory()
    const pool = new RelayPool(['wss://a'], { createSocket: factory })
    const onEvent = vi.fn()
    pool.subscribe([{}], { onEvent })
    pool.connect()
    sockets[0]!.open()
    const first = ev(0)
    sockets[0]!.receive(['EVENT', 's1', first])
    for (let i = 1; i <= SEEN_CACHE_SIZE; i++) sockets[0]!.receive(['EVENT', 's1', { ...first, id: `id${i}` }])
    sockets[0]!.receive(['EVENT', 's1', first])
    expect(onEvent).toHaveBeenCalledTimes(SEEN_CACHE_SIZE + 2)
  })

  it('handles an empty relay list', async () => {
    const pool = new RelayPool([])
    const onEose = vi.fn()
    pool.subscribe([{}], { onEvent: () => {}, onEose })
    pool.subscribe([{}], { onEvent: () => {} })
    expect(onEose).toHaveBeenCalledTimes(1)
    await expect(pool.publish(ev(1))).resolves.toEqual([])
  })

  it('publishes to every relay', async () => {
    const { factory, sockets } = fakeFactory()
    const pool = new RelayPool(['wss://a', 'wss://b'], { createSocket: factory })
    pool.connect()
    for (const s of sockets) s.open()
    const event = ev(5)
    const results = pool.publish(event)
    sockets[0]!.receive(['OK', event.id, true, ''])
    sockets[1]!.receive(['OK', event.id, false, 'blocked'])
    await expect(results).resolves.toEqual([
      { relay: 'wss://a', ok: true, message: '' },
      { relay: 'wss://b', ok: false, message: 'blocked' },
    ])
  })
})
