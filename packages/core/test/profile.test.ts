import { describe, expect, it, vi } from 'vitest'
import { finalizeEvent, verifyEvent } from 'nostr-tools/pure'
import { parseProfile } from '@friday/schema'
import { createIdentity, FridayClient, MemoryChatStore } from '../src'
import { MiniRelay, tick } from './helpers'

function setup(relay = new MiniRelay(), identity = createIdentity().identity, store = new MemoryChatStore()) {
  const client = new FridayClient({ identity, store, relays: ['wss://mini'], createSocket: relay.factory, syncTimeoutMs: 20 })
  return { client, relay, identity, store }
}
function event(identity: ReturnType<typeof createIdentity>['identity'], content: object, created_at = 100) {
  return finalizeEvent({ kind: 0, tags: [], created_at, content: JSON.stringify(content) }, identity.secretKey)
}

describe('independent public user seed', () => {
  it('parses a public decimal seed and preserves unknown profile fields', () => {
    expect(parseProfile('{"friday_seed":"12345678901234567890","custom":{"a":1}}')).toEqual({ friday_seed: '12345678901234567890', custom: { a: 1 } })
    expect(parseProfile('{"friday_seed":"not-a-seed","name":"Alice"}')).toEqual({ name: 'Alice' })
  })
  it('creates and persists one independent random seed, including concurrent calls and reload', async () => {
    const { client, identity, store } = setup()
    const seeds = await Promise.all([client.ensureMySeed(), client.ensureMySeed()])
    expect(seeds[0]).toMatch(/^[1-9][0-9]{0,38}$/)
    expect(seeds[1]).toBe(seeds[0])
    expect(await setup(undefined, identity, store).client.ensureMySeed()).toBe(seeds[0])
    expect(await setup(undefined, identity).client.ensureMySeed()).not.toBe(seeds[0])
    expect(client.pubkey).toBe(identity.pubkey)
    client.stop()
  })
  it('imports the latest signed public seed before generating and preserves unknown fields on publish', async () => {
    const { client, identity, relay } = setup()
    relay.events.push(event(identity, { name: 'Old', friday_seed: '123', custom: { a: 1 } }, 100), event(identity, { name: 'New', friday_seed: '456', custom: { b: 2 } }, 101))
    await client.start()
    expect(await client.mySeed()).toBe('456')
    await client.setMyName('Updated')
    const published = relay.events.at(-1)!
    expect(verifyEvent(published)).toBe(true)
    expect(JSON.parse(published.content)).toMatchObject({ name: 'Updated', friday_seed: '456', custom: { b: 2 } })
    client.stop()
  })
  it('ignores forged and malformed events, and updates watched peers from signed kind 0', async () => {
    const { client, relay } = setup()
    const peer = createIdentity().identity
    await client.start()
    client.watchProfiles([peer.pubkey])
    relay.broadcast(event(peer, { friday_seed: '789', unknown: true }))
    await tick(); await client.idle()
    expect((await client.profile(peer.pubkey)).friday_seed).toBe('789')
    const valid = event(peer, { friday_seed: '999' }, 102)
    relay.broadcast({ ...valid, content: '{"friday_seed":"111"}' })
    relay.broadcast(event(peer, ['wrong-shape'], 103))
    await tick(); await client.idle()
    expect((await client.profile(peer.pubkey)).friday_seed).toBe('789')
    client.stop()
  })
  it('offline startup and edits never replace an existing seed or publish an incomplete profile', async () => {
    const { client } = setup()
    const seed = await client.ensureMySeed()
    const publish = vi.spyOn(client.pool, 'publish')
    vi.spyOn(client.pool, 'connect').mockImplementation(() => {})
    await client.start()
    await client.setMyName('Offline')
    expect(await client.mySeed()).toBe(seed)
    expect(publish).not.toHaveBeenCalled()
    client.stop()
  })
  it('retains offline name edits after reopening and merges unknown public fields before publish', async () => {
    const { client, identity, store, relay } = setup()
    const seed = await client.ensureMySeed()
    await client.setMyName('Local edit')
    relay.events.push(event(identity, { name: 'Remote old', friday_seed: seed, extension: 42 }))
    const reopened = setup(relay, identity, store).client
    await reopened.start()
    expect(await reopened.myName()).toBe('Local edit')
    expect(JSON.parse(relay.events.at(-1)!.content)).toMatchObject({ name: 'Local edit', extension: 42, friday_seed: seed })
    reopened.stop()
  })
  it('waits for public profile sync when inbox EOSE arrives before profiles', async () => {
    const { client, identity, relay } = setup()
    relay.events.push(event(identity, { friday_seed: '321' }))
    const subscribe = client.pool.subscribe.bind(client.pool)
    vi.spyOn(client.pool, 'subscribe').mockImplementation((filters, handlers) => subscribe(filters, filters[0]?.kinds?.includes(0) ? {
      onEvent: (e, r) => { setTimeout(() => handlers.onEvent(e, r), 5) },
      onEose: () => { setTimeout(() => handlers.onEose?.(), 10) },
    } : handlers))
    await client.start()
    expect(await client.mySeed()).toBe('321')
    client.stop()
  })
})
