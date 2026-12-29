import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { describe, expect, it } from 'vitest'
import { canRead, isEvent, isFilter, sameRelay, TokenBucket, tagValue, wantsGiftWraps } from '../src'

const sk = generateSecretKey()
const event = finalizeEvent({ kind: 1, content: 'x', tags: [['p', 'a'.repeat(64)], ['d', 'slug']], created_at: 1 }, sk)

describe('policy', () => {
  it('validates event shape', () => {
    expect(isEvent(event)).toBe(true)
    expect(isEvent({ ...event, id: 'nope' })).toBe(false)
    expect(isEvent({ ...event, tags: [[1]] })).toBe(false)
    expect(isEvent(null)).toBe(false)
  })

  it('validates filters including tag filters', () => {
    expect(isFilter({ kinds: [1], '#p': ['x'], limit: 5 })).toBe(true)
    expect(isFilter({ '#pp': ['x'] })).toBe(false)
    expect(isFilter({ '#p': 'x' })).toBe(false)
    expect(isFilter({ '#p': [1] })).toBe(false)
    expect(isFilter({ ids: ['short'] })).toBe(false)
    expect(isFilter({ search: 'ignored extension' })).toBe(true)
  })

  it('restricts gift wraps to authenticated recipients', () => {
    const recipient = getPublicKey(generateSecretKey())
    const wrap = { ...event, kind: 1059, tags: [['p', recipient]] }
    expect(canRead(event, new Set())).toBe(true)
    expect(canRead(wrap, new Set())).toBe(false)
    expect(canRead(wrap, new Set([recipient]))).toBe(true)
    expect(canRead({ ...wrap, tags: [['e', recipient], ['p']] }, new Set([recipient]))).toBe(false)
    expect(wantsGiftWraps([{ kinds: [1] }, { kinds: [1059] }])).toBe(true)
    expect(wantsGiftWraps([{ kinds: [1] }, {}])).toBe(false)
  })

  it('compares relay urls by host', () => {
    expect(sameRelay('wss://relay.example/', 'wss://relay.example')).toBe(true)
    expect(sameRelay('wss://other.example', 'wss://relay.example')).toBe(false)
    expect(sameRelay('not a url', 'wss://relay.example')).toBe(false)
  })

  it('reads tag values', () => {
    expect(tagValue(event, 'd')).toBe('slug')
    expect(tagValue(event, 'z')).toBeUndefined()
  })

  it('rate limits with refill', () => {
    let now = 0
    const bucket = new TokenBucket(2, () => now)
    expect(bucket.take()).toBe(true)
    expect(bucket.take()).toBe(true)
    expect(bucket.take()).toBe(false)
    now += 30_000
    expect(bucket.take()).toBe(true)
    expect(bucket.take()).toBe(false)
    now += 10 * 60_000
    expect(bucket.take()).toBe(true)
    expect(bucket.take()).toBe(true)
    expect(bucket.take()).toBe(false)
    expect(new TokenBucket(1).take()).toBe(true)
  })
})
