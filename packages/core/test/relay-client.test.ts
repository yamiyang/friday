import { finalizeEvent, generateSecretKey, type NostrEvent } from 'nostr-tools/pure'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSocketFactory, RelayClient, type RelayClientOptions, type RelayStatus } from '../src'
import { fakeFactory, type FakeSocket } from './helpers'

const sk = generateSecretKey()
// Plain JSON copy: drops nostr-tools' cached "verified" symbol, like events coming off the wire.
const makeEvent = (content = 'x'): NostrEvent =>
  JSON.parse(JSON.stringify(finalizeEvent({ kind: 1, content, tags: [], created_at: 1 }, sk)))
const signAuth = (t: Parameters<NonNullable<RelayClientOptions['signAuth']>>[0]) => finalizeEvent(t, sk)

function setup(opts: RelayClientOptions = {}) {
  const { factory, sockets } = fakeFactory()
  const client = new RelayClient('wss://relay.test', { createSocket: factory, minBackoffMs: 100, maxBackoffMs: 250, ...opts })
  const statuses: RelayStatus[] = []
  client.on('status', (s) => statuses.push(s))
  const current = () => sockets.at(-1) as FakeSocket
  return { client, sockets, current, statuses }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('RelayClient connection', () => {
  it('connects once and reports status', () => {
    const { client, sockets, current, statuses } = setup()
    expect(client.status).toBe('idle')
    client.connect()
    client.connect()
    expect(sockets).toHaveLength(1)
    current().open()
    client.connect()
    expect(sockets).toHaveLength(1)
    expect(statuses).toEqual(['connecting', 'open'])
    expect(current().url).toBe('wss://relay.test')
  })

  it('reconnects with capped exponential backoff and resubscribes', () => {
    const { client, sockets, current, statuses } = setup()
    const onEvent = vi.fn()
    client.subscribe([{ kinds: [1] }], { onEvent })
    client.connect()
    current().open()
    expect(current().sent).toEqual([['REQ', 's1', { kinds: [1] }]])

    current().drop()
    expect(client.status).toBe('disconnected')
    client.connect() // no-op while a reconnect is scheduled
    expect(sockets).toHaveLength(1)
    vi.advanceTimersByTime(100)
    expect(sockets).toHaveLength(2)
    current().drop()
    vi.advanceTimersByTime(199)
    expect(sockets).toHaveLength(2)
    vi.advanceTimersByTime(1)
    current().drop()
    vi.advanceTimersByTime(250)
    expect(sockets).toHaveLength(4)
    current().open()
    expect(current().sent).toEqual([['REQ', 's1', { kinds: [1] }]])
    // backoff resets after a successful open
    current().drop()
    vi.advanceTimersByTime(100)
    expect(sockets).toHaveLength(5)
    expect(statuses).toContain('disconnected')
  })

  it('reconnects when a refused connection reports an error without closing', () => {
    // Node 22 does this. The browser reports both, which must not count twice.
    const { client, sockets, current } = setup()
    client.connect()
    const refused = current()
    refused.onerror!({})
    expect(client.status).toBe('disconnected')
    refused.onclose!({})
    vi.advanceTimersByTime(100)
    expect(sockets).toHaveLength(2)
    refused.onerror!({})
    current().open()
    expect(client.status).toBe('open')
  })

  it('treats factory errors as disconnects', () => {
    let fail = true
    const { factory, sockets } = fakeFactory()
    const client = new RelayClient('wss://x', {
      minBackoffMs: 10,
      createSocket: (url) => {
        if (fail) throw new Error('bad url')
        return factory(url)
      },
    })
    client.connect()
    expect(client.status).toBe('disconnected')
    fail = false
    vi.advanceTimersByTime(10)
    expect(sockets).toHaveLength(1)
  })

  it('ignores stale sockets', () => {
    const { client, sockets, current } = setup()
    const onEvent = vi.fn()
    client.subscribe([{}], { onEvent })
    client.connect()
    const first = current()
    first.drop()
    vi.advanceTimersByTime(100)
    const second = current()
    first.open()
    first.receive(['EVENT', 's1', makeEvent()])
    first.drop()
    expect(onEvent).not.toHaveBeenCalled()
    expect(client.status).toBe('connecting')
    second.open()
    expect(client.status).toBe('open')
    expect(sockets).toHaveLength(2)
  })

  it('closes cleanly and can reconnect', async () => {
    const { client, sockets, current } = setup()
    client.close() // close before ever connecting
    client.connect()
    current().open()
    const pending = client.publish(makeEvent())
    client.close()
    expect(current().closed).toBe(true)
    await expect(pending).resolves.toEqual({ relay: 'wss://relay.test', ok: false, message: 'closed' })
    await expect(client.publish(makeEvent('y'))).resolves.toMatchObject({ ok: false, message: 'closed' })
    current().drop() // late close event from the closed socket is ignored
    vi.advanceTimersByTime(1000)
    expect(sockets).toHaveLength(1)
    client.connect()
    expect(sockets).toHaveLength(2)
  })

  it('default socket factory uses global WebSocket', () => {
    vi.useRealTimers()
    const socket = defaultSocketFactory('ws://127.0.0.1:9')
    expect(socket).toBeInstanceOf(WebSocket)
    socket.onerror = () => {}
    socket.close()
    expect(new RelayClient('ws://x').status).toBe('idle')
  })
})

describe('RelayClient subscriptions', () => {
  it('delivers events, EOSE once and closes', () => {
    const { client, current } = setup()
    client.connect()
    current().open()
    const onEvent = vi.fn()
    const onEose = vi.fn()
    const sub = client.subscribe([{ kinds: [1] }], { onEvent, onEose })
    const event = makeEvent()
    current().receive(['EVENT', sub.id, event])
    current().receive(['EVENT', 'unknown', event])
    current().receive(['EOSE', sub.id])
    current().receive(['EOSE', sub.id])
    current().receive(['EOSE', 'unknown'])
    expect(onEvent).toHaveBeenCalledWith(event)
    expect(onEvent).toHaveBeenCalledTimes(1)
    expect(onEose).toHaveBeenCalledTimes(1)
    sub.close()
    sub.close()
    expect(current().sent.filter((m) => m[0] === 'CLOSE')).toEqual([['CLOSE', sub.id]])
  })

  it('handles EOSE without handler and ignores junk frames', () => {
    const { client, current } = setup()
    client.connect()
    current().open()
    const sub = client.subscribe([{}], { onEvent: () => {} })
    current().receive(['EOSE', sub.id])
    current().receive('not json')
    current().receive({ not: 'array' })
    current().receive(['NOTICE', 'hello'])
    expect(client.status).toBe('open')
  })

  it('reports CLOSED to the handler', () => {
    const { client, current } = setup()
    client.connect()
    current().open()
    const onClosed = vi.fn()
    const sub = client.subscribe([{}], { onEvent: () => {}, onClosed })
    current().receive(['CLOSED', sub.id, 'error: nope'])
    current().receive(['CLOSED', sub.id, 'again'])
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(onClosed).toHaveBeenCalledWith('error: nope')
    const quiet = client.subscribe([{}], { onEvent: () => {} })
    current().receive(['CLOSED', quiet.id])
  })

  it('does not retry auth-required without a signer', () => {
    const { client, current } = setup()
    client.connect()
    current().open()
    const onClosed = vi.fn()
    const sub = client.subscribe([{}], { onEvent: () => {}, onClosed })
    current().receive(['CLOSED', sub.id, 'auth-required: login'])
    current().receive(['AUTH', 'challenge'])
    expect(onClosed).toHaveBeenCalledWith('auth-required: login')
    expect(current().sent.some((m) => m[0] === 'AUTH')).toBe(false)
  })
})

describe('RelayClient auth', () => {
  it('authenticates and retries auth-required subscriptions once', async () => {
    const { client, current } = setup({ signAuth, now: () => 42 })
    client.connect()
    current().open()
    const onClosed = vi.fn()
    const sub = client.subscribe([{ kinds: [1059] }], { onEvent: () => {}, onClosed })
    const gone = client.subscribe([{ kinds: [1059] }], { onEvent: () => {} })
    current().receive(['CLOSED', sub.id, 'auth-required: please'])
    current().receive(['CLOSED', gone.id, 'auth-required: please'])
    gone.close()
    current().receive(['AUTH', 'abc'])
    await vi.waitFor(() => expect(current().last()?.[0]).toBe('AUTH'))
    const auth = current().last()?.[1] as NostrEvent
    expect(auth.kind).toBe(22242)
    expect(auth.created_at).toBe(42)
    expect(auth.tags).toEqual([
      ['relay', 'wss://relay.test'],
      ['challenge', 'abc'],
    ])
    current().receive(['OK', auth.id, true, ''])
    expect(client.authenticated).toBe(true)
    expect(current().last()).toEqual(['REQ', sub.id, { kinds: [1059] }])

    // already authenticated: retry immediately; second failure is final
    current().receive(['CLOSED', sub.id, 'auth-required: still no'])
    current().receive(['CLOSED', sub.id, 'auth-required: still no'])
    expect(onClosed).toHaveBeenCalledWith('auth-required: still no')
  })

  it('handles rejected auth, non-string challenge and signer failures', async () => {
    const signer = vi.fn(signAuth)
    const { client, current } = setup({ signAuth: signer })
    client.connect()
    current().open()
    current().receive(['AUTH', 123])
    expect(signer).not.toHaveBeenCalled()
    current().receive(['AUTH', 'c1'])
    await vi.waitFor(() => expect(current().last()?.[0]).toBe('AUTH'))
    const auth = current().last()?.[1] as NostrEvent
    current().receive(['OK', auth.id, false, 'invalid'])
    expect(client.authenticated).toBe(false)

    signer.mockImplementationOnce(() => {
      throw new Error('locked')
    })
    current().receive(['AUTH', 'c2'])
    await Promise.resolve()
    expect(client.authenticated).toBe(false)
  })

  it('uses the default clock and drops auth if the socket changed meanwhile', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const { client, current, sockets } = setup({
      signAuth: async (t) => {
        await gate
        return signAuth(t)
      },
    })
    client.connect()
    const first = current()
    first.open()
    first.receive(['AUTH', 'slow'])
    first.drop()
    release()
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(first.sent.some((m) => m[0] === 'AUTH')).toBe(false)
    vi.advanceTimersByTime(100)
    expect(sockets).toHaveLength(2)
  })

  it('signs one AUTH event per identity and re-authenticates live connections', async () => {
    const sk2 = generateSecretKey()
    // finalizeEvent mutates its template, so each signature needs a fresh copy
    const multi = (t: Parameters<typeof signAuth>[0]) => [
      signAuth({ ...t, tags: t.tags.map((x) => [...x]) }),
      finalizeEvent({ ...t, tags: t.tags.map((x) => [...x]) }, sk2),
    ]
    const { client, current } = setup({ signAuth: multi })
    client.connect()
    current().open()
    current().receive(['AUTH', 'abc'])
    const auths = () => current().sent.filter((m) => m[0] === 'AUTH').map((m) => m[1] as NostrEvent)
    await vi.waitFor(() => expect(auths()).toHaveLength(2))
    const [a, b] = auths()
    expect(a!.id).not.toBe(b!.id)
    current().receive(['OK', a!.id, true, ''])
    expect(client.authenticated).toBe(false)
    current().receive(['OK', b!.id, false, 'nope'])
    expect(client.authenticated).toBe(true)

    // a subscription waiting for auth is released once the whole round settles
    const onClosed = vi.fn()
    const sub = client.subscribe([{ kinds: [1059] }], { onEvent: () => {}, onClosed })
    current().receive(['CLOSED', sub.id, 'auth-required: please'])
    client.reauthenticate()
    const round = auths().slice(-2)
    expect(round).toHaveLength(2)
    current().receive(['OK', round[0]!.id, true, ''])
    current().receive(['OK', round[1]!.id, true, ''])
    expect(current().last()).toEqual(['REQ', sub.id, { kinds: [1059] }])
    client.close()
  })

  it('reauthenticate is a no-op without a challenge or an open socket, and survives signer failures', async () => {
    const signer = vi.fn(signAuth)
    const { client, current } = setup({ signAuth: signer })
    client.connect()
    client.reauthenticate()
    current().open()
    client.reauthenticate()
    expect(signer).not.toHaveBeenCalled()

    // once a challenge is known, a failing signer must not crash the connection
    current().receive(['AUTH', 'abc'])
    await vi.waitFor(() => expect(signer).toHaveBeenCalled())
    signer.mockImplementationOnce(() => {
      throw new Error('locked')
    })
    client.reauthenticate()
    await Promise.resolve()
    expect(client.authenticated).toBe(false)
    client.close()
  })
})

describe('RelayClient publish', () => {
  it('queues until open, resolves on OK and dedupes concurrent publishes', async () => {
    const { client, current } = setup()
    const event = makeEvent()
    client.connect()
    const p1 = client.publish(event)
    const p2 = client.publish(event)
    expect(p2).toBe(p1)
    current().open()
    expect(current().sent).toEqual([['EVENT', event]])
    current().receive(['OK', event.id, true, 'duplicate:'])
    await expect(p1).resolves.toEqual({ relay: 'wss://relay.test', ok: true, message: 'duplicate:' })
    current().receive(['OK', event.id, true])
    current().receive(['OK'])
  })

  it('times out and resends after reconnect', async () => {
    const { client, current } = setup({ publishTimeoutMs: 1000 })
    client.connect()
    current().open()
    const event = makeEvent()
    const pending = client.publish(event)
    current().drop()
    vi.advanceTimersByTime(100)
    current().open()
    expect(current().sent).toEqual([['EVENT', event]])
    current().receive(['OK', event.id, false])
    await expect(pending).resolves.toEqual({ relay: 'wss://relay.test', ok: false, message: '' })

    const late = client.publish(makeEvent('late'))
    vi.advanceTimersByTime(1000)
    await expect(late).resolves.toMatchObject({ ok: false, message: 'timeout' })
  })

  it('retries auth-required publishes after auth', async () => {
    const { client, current } = setup({ signAuth, publishTimeoutMs: 1000 })
    client.connect()
    current().open()
    const lostEvent = makeEvent('lost')
    const lost = client.publish(lostEvent)
    current().receive(['OK', lostEvent.id, false, 'auth-required: login'])
    vi.advanceTimersByTime(1000)
    await expect(lost).resolves.toMatchObject({ ok: false, message: 'timeout' })

    const event = makeEvent()
    const pending = client.publish(event)
    current().receive(['OK', event.id, false, 'auth-required: login'])
    current().receive(['AUTH', 'ch'])
    await vi.waitFor(() => expect(current().last()?.[0]).toBe('AUTH'))
    const auth = current().last()?.[1] as NostrEvent
    current().receive(['OK', auth.id, true])
    expect(current().last()).toEqual(['EVENT', event])
    expect(current().sent.filter((m) => m[0] === 'EVENT' && (m[1] as NostrEvent).id === lostEvent.id)).toHaveLength(1)
    current().receive(['OK', event.id, true, ''])
    await expect(pending).resolves.toMatchObject({ ok: true })
  })

  it('retries immediately when already authenticated, then gives up', async () => {
    const { client, current } = setup({ signAuth })
    client.connect()
    current().open()
    current().receive(['AUTH', 'ch'])
    await vi.waitFor(() => expect(current().last()?.[0]).toBe('AUTH'))
    current().receive(['OK', (current().last()?.[1] as NostrEvent).id, true])
    const event = makeEvent()
    const pending = client.publish(event)
    current().receive(['OK', event.id, false, 'auth-required: again'])
    expect(current().last()).toEqual(['EVENT', event])
    current().receive(['OK', event.id, false, 'auth-required: again'])
    await expect(pending).resolves.toEqual({ relay: 'wss://relay.test', ok: false, message: 'auth-required: again' })
  })
})
