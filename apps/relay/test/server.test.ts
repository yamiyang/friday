import { createIdentity, sealMessage } from '@friday/core'
import { finalizeEvent, generateSecretKey, getPublicKey, type NostrEvent } from 'nostr-tools/pure'
import { afterEach, describe, expect, it } from 'vitest'
import { type EventStore, type RelayOptions, type RunningRelay, SqliteEventStore, startRelay } from '../src'
import { plain, TestClient } from './helpers'

const running: RunningRelay[] = []
const clients: TestClient[] = []

async function setup(opts: Partial<RelayOptions> = {}) {
  const relay = await startRelay({ store: new SqliteEventStore(':memory:'), port: 0, host: '127.0.0.1', ...opts })
  running.push(relay)
  const connect = async () => {
    const client = await TestClient.connect(relay.url)
    clients.push(client)
    return client
  }
  return { relay, connect }
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close()
  for (const r of running.splice(0)) await r.close()
})

const sk = generateSecretKey()
const note = (content = 'hello', kind = 1, created_at = Math.floor(Date.now() / 1000), tags: string[][] = []) =>
  plain(finalizeEvent({ kind, content, tags, created_at }, sk))
const authEvent = (key: Uint8Array, challenge: string, relay: string, created_at = Math.floor(Date.now() / 1000)) =>
  plain(finalizeEvent({ kind: 22242, content: '', created_at, tags: [['relay', relay], ['challenge', challenge]] }, key))

describe('relay protocol', () => {
  it('stores, serves and broadcasts events', async () => {
    const { relay, connect } = await setup()
    const a = await connect()
    const b = await connect()
    expect(relay.connections).toBe(2)
    await a.challenge()

    b.send(['REQ', 'live', { kinds: [1] }])
    expect((await b.collect('live')).events).toEqual([])

    const event = note()
    a.send(['EVENT', event])
    expect(await a.type('OK', event.id)).toEqual(['OK', event.id, true, ''])
    expect(await b.type('EVENT', 'live')).toEqual(['EVENT', 'live', event])

    a.send(['EVENT', event])
    expect(await a.type('OK', event.id)).toEqual(['OK', event.id, true, 'duplicate: already have this event'])

    a.send(['REQ', 'history', { authors: [event.pubkey] }])
    expect(await a.collect('history')).toEqual({ events: [event], end: ['EOSE', 'history'] })

    b.send(['CLOSE', 'live'])
    const other = note('second')
    a.send(['EVENT', other])
    await a.type('OK', other.id)
    b.send(['REQ', 'probe', { ids: [other.id] }])
    await b.collect('probe')
    expect(b.frames.some((f) => f[1] === 'live')).toBe(false)
  })

  it('rejects bad frames and events', async () => {
    const { connect } = await setup({ now: () => 1_000_000 })
    const c = await connect()
    c.send('{nope')
    expect(await c.type('NOTICE')).toEqual(['NOTICE', 'invalid: bad json'])
    c.send({ not: 'array' })
    expect(await c.type('NOTICE')).toEqual(['NOTICE', 'invalid: not a nostr message'])
    c.send([42])
    expect((await c.type('NOTICE'))[1]).toBe('invalid: not a nostr message')
    c.send(['COUNT', 'x'])
    expect(await c.type('NOTICE')).toEqual(['NOTICE', 'unsupported: COUNT'])

    c.send(['EVENT', { id: 'x' }])
    expect(await c.type('OK')).toEqual(['OK', '', false, 'invalid: malformed event'])

    const forged = { ...note('a', 1, 1_000_000), content: 'tampered' }
    c.send(['EVENT', forged])
    expect((await c.type('OK', forged.id))[3]).toBe('invalid: bad signature')

    const future = note('later', 1, 1_000_000 + 3600)
    c.send(['EVENT', future])
    expect((await c.type('OK', future.id))[3]).toBe('invalid: created_at is in the future')

    const auth = note('', 22242, 1_000_000)
    c.send(['EVENT', auth])
    expect((await c.type('OK', auth.id))[3]).toBe('invalid: auth events are not published')

    const v2 = note('v2', 0, 999_990)
    const v1 = note('v1', 0, 999_980)
    c.send(['EVENT', v2])
    await c.type('OK', v2.id)
    c.send(['EVENT', v1])
    expect((await c.type('OK', v1.id))[3]).toBe('invalid: a newer version of this event exists')
  })

  it('relays ephemeral events without storing them', async () => {
    const { connect } = await setup()
    const a = await connect()
    const b = await connect()
    b.send(['REQ', 's', { kinds: [20001] }])
    await b.collect('s')
    b.send(['REQ', 'unrelated', { kinds: [1] }])
    await b.collect('unrelated')
    const typing = note('typing', 20001)
    a.send(['EVENT', typing])
    expect(await a.type('OK', typing.id)).toEqual(['OK', typing.id, true, ''])
    expect((await b.type('EVENT', 's'))[2]).toEqual(typing)
    expect(b.frames.some((f) => f[1] === 'unrelated')).toBe(false)
    a.send(['REQ', 'h', { kinds: [20001] }])
    expect((await a.collect('h')).events).toEqual([])
  })

  it('rate limits publishers', async () => {
    const { connect } = await setup({ eventsPerMinute: 1, nowMs: () => 0 })
    const c = await connect()
    const first = note('1')
    const second = note('2')
    c.send(['EVENT', first])
    c.send(['EVENT', second])
    expect((await c.type('OK', first.id))[2]).toBe(true)
    expect((await c.type('OK', second.id))[3]).toBe('rate-limited: slow down')
  })

  it('validates subscriptions', async () => {
    const { connect } = await setup({ maxSubscriptions: 1, maxFilters: 2 })
    const c = await connect()
    for (const id of [5, '', 'x'.repeat(65)]) {
      c.send(['REQ', id, {}])
      expect(await c.type('NOTICE')).toEqual(['NOTICE', 'invalid: bad subscription id'])
    }
    c.send(['REQ', 'a'])
    expect(await c.type('CLOSED', 'a')).toEqual(['CLOSED', 'a', 'invalid: bad filters'])
    c.send(['REQ', 'a', {}, {}, {}])
    expect((await c.type('CLOSED', 'a'))[2]).toBe('invalid: bad filters')
    c.send(['REQ', 'a', { kinds: 'x' }])
    expect((await c.type('CLOSED', 'a'))[2]).toBe('invalid: bad filters')
    c.send(['REQ', 'a', {}])
    await c.collect('a')
    c.send(['REQ', 'a', { kinds: [1] }])
    await c.collect('a')
    c.send(['REQ', 'b', {}])
    expect(await c.type('CLOSED', 'b')).toEqual(['CLOSED', 'b', 'rate-limited: too many subscriptions'])
  })

  it('reports store failures', async () => {
    const broken: EventStore = {
      save: async () => {
        throw new Error('disk full')
      },
      query: async () => {
        throw 'offline'
      },
      close: async () => {},
    }
    const { connect } = await setup({ store: broken })
    const c = await connect()
    const event = note()
    c.send(['EVENT', event])
    expect((await c.type('OK', event.id))[3]).toBe('error: disk full')
    c.send(['REQ', 's', {}])
    expect(await c.type('CLOSED', 's')).toEqual(['CLOSED', 's', 'error: offline'])
  })
})

describe('NIP-42 auth and gift wrap privacy', () => {
  it('only delivers gift wraps to their authenticated recipient', async () => {
    const { relay, connect } = await setup({ url: 'ws://relay.friday.test' })
    const alice = createIdentity().identity
    const bob = createIdentity().identity
    const eve = createIdentity().identity
    const { wraps } = sealMessage(alice, [bob.pubkey], { text: 'secret' }, { createdAt: 1 })
    const toBob = plain(wraps[0]!.event)

    const sender = await connect()
    sender.send(['EVENT', toBob])
    expect((await sender.type('OK', toBob.id))[2]).toBe(true)

    const anon = await connect()
    anon.send(['REQ', 'inbox', { kinds: [1059], '#p': [bob.pubkey] }])
    expect((await anon.type('CLOSED', 'inbox'))[2]).toMatch(/^auth-required:/)
    anon.send(['REQ', 'all', {}])
    expect((await anon.collect('all')).events).toEqual([])

    const eveClient = await connect()
    const eveChallenge = await eveClient.challenge()
    const eveAuth = authEvent(eve.secretKey, eveChallenge, 'ws://relay.friday.test/')
    eveClient.send(['AUTH', eveAuth])
    expect(await eveClient.type('OK', eveAuth.id)).toEqual(['OK', eveAuth.id, true, ''])
    eveClient.send(['REQ', 'snoop', { kinds: [1059], '#p': [bob.pubkey] }])
    expect((await eveClient.collect('snoop')).events).toEqual([])

    const bobClient = await connect()
    const challenge = await bobClient.challenge()
    const auth = authEvent(bob.secretKey, challenge, 'ws://relay.friday.test')
    bobClient.send(['AUTH', auth])
    await bobClient.type('OK', auth.id)
    bobClient.send(['REQ', 'inbox', { kinds: [1059], '#p': [bob.pubkey] }])
    expect((await bobClient.collect('inbox')).events).toEqual([toBob])

    // live delivery follows the same rule
    const second = plain(sealMessage(alice, [bob.pubkey], { text: 'again' }, { createdAt: 2 }).wraps[0]!.event)
    sender.send(['EVENT', second])
    expect((await bobClient.type('EVENT', 'inbox'))[2]).toEqual(second)
    anon.send(['REQ', 'live', { kinds: [1059] }])
    await anon.type('CLOSED', 'live')
    expect(anon.frames.some((f) => f[0] === 'EVENT')).toBe(false)
    expect(relay.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/)
  })

  it('rejects invalid auth attempts', async () => {
    const { connect } = await setup({ url: 'ws://relay.friday.test', now: () => 1_000_000 })
    const c = await connect()
    const challenge = await c.challenge()
    const key = generateSecretKey()
    const attempt = async (payload: unknown, expectedId: string, reason: string) => {
      c.send(['AUTH', payload])
      expect(await c.type('OK', expectedId)).toEqual(['OK', expectedId, false, reason])
    }
    await attempt({ junk: true }, '', 'invalid: bad auth event')
    const wrongKind = plain(finalizeEvent({ kind: 1, content: '', tags: [], created_at: 1_000_000 }, key))
    await attempt(wrongKind, wrongKind.id, 'invalid: bad auth event')
    const tampered = { ...authEvent(key, challenge, 'ws://relay.friday.test', 1_000_000), content: 'x' }
    await attempt(tampered, tampered.id, 'invalid: bad auth event')
    const wrongChallenge = authEvent(key, 'other', 'ws://relay.friday.test', 1_000_000)
    await attempt(wrongChallenge, wrongChallenge.id, 'invalid: challenge mismatch')
    const expired = authEvent(key, challenge, 'ws://relay.friday.test', 1_000_000 - 3600)
    await attempt(expired, expired.id, 'invalid: auth event expired')
    const wrongRelay = authEvent(key, challenge, 'ws://elsewhere.test', 1_000_000)
    await attempt(wrongRelay, wrongRelay.id, 'invalid: wrong relay')
    const noRelayTag = plain(
      finalizeEvent({ kind: 22242, content: '', created_at: 1_000_000, tags: [['challenge', challenge]] }, key),
    )
    await attempt(noRelayTag, noRelayTag.id, 'invalid: wrong relay')
  })

  it('skips the relay tag check when no public url is configured', async () => {
    const { connect } = await setup()
    const c = await connect()
    const key = generateSecretKey()
    const auth = authEvent(key, await c.challenge(), 'ws://anything')
    c.send(['AUTH', auth])
    expect((await c.type('OK', auth.id))[2]).toBe(true)
    expect(getPublicKey(key)).toBe(auth.pubkey)
  })
})

describe('relay server', () => {
  it('serves NIP-11 info and a plain landing page', async () => {
    const { relay } = await setup({ name: 'test-relay' })
    const http = relay.url.replace('ws://', 'http://')
    const info = await fetch(http, { headers: { accept: 'application/nostr+json' } })
    expect(info.headers.get('access-control-allow-origin')).toBe('*')
    expect(await info.json()).toMatchObject({ name: 'test-relay', supported_nips: expect.arrayContaining([17, 42, 59]) })
    const page = await fetch(http)
    expect(await page.text()).toContain('Friday relay')
  })

  it('applies defaults and reports host addresses', async () => {
    const store = new SqliteEventStore(':memory:')
    const anyHost = await startRelay({ store, port: 0, host: '0.0.0.0' })
    running.push(anyHost)
    expect(anyHost.url).toBe(`ws://127.0.0.1:${anyHost.port}`)
    const noHost = await startRelay({ store, port: 0 })
    running.push(noHost)
    expect(noHost.url).toMatch(/^ws:\/\/127\.0\.0\.1:/)
    const c = await TestClient.connect(noHost.url)
    clients.push(c)
    const event = note()
    c.send(['EVENT', event])
    expect((await c.type('OK', event.id))[2]).toBe(true)
  })

  it('uses port 7447 by default and surfaces listen errors', async () => {
    const first = await startRelay({ store: new SqliteEventStore(':memory:'), host: '127.0.0.1' }).catch(
      (err: NodeJS.ErrnoException) => err,
    )
    if (first instanceof Error) {
      expect(first.code).toBe('EADDRINUSE')
    } else {
      running.push(first)
      expect(first.port).toBe(7447)
    }
    const { relay } = await setup()
    await expect(
      startRelay({ store: new SqliteEventStore(':memory:'), host: '127.0.0.1', port: relay.port }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' })
  })

  it('terminates open connections on close', async () => {
    const { relay, connect } = await setup()
    const c = await connect()
    const closed = new Promise((resolve) => c.ws.once('close', resolve))
    await relay.close()
    running.splice(running.indexOf(relay), 1)
    await closed
    expect(relay.connections).toBe(0)
  })
})

export type { NostrEvent }
