import * as nip44 from 'nostr-tools/nip44'
import { afterEach, expect, it, vi } from 'vitest'
import { finalizeEvent, generateSecretKey, type NostrEvent } from 'nostr-tools/pure'
import {
  startMigration,
  type MigrationOptions,
  type MigrationState,
  type MigrationHandle,
} from '../src/migration'
import { RelayClient, type SocketLike } from '../src/relay-client'

vi.mock('nostr-tools/nip44', { spy: true })

const start = 1_800_000_000_000
const expired = start + 600_000
const handles: MigrationHandle[] = []
const options: MigrationOptions = {
  role: 'send',
  iterations: 1,
  relays: ['ws://fixture.invalid'],
  now: () => start,
  passphrase: 'disposable test fixture 123',
  onState: () => {},
}
afterEach(() => {
  for (const handle of handles.splice(0)) handle.cancel()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

class Wire implements SocketLike {
  onopen: SocketLike['onopen'] = null
  onclose: SocketLike['onclose'] = null
  onerror: SocketLike['onerror'] = null
  onmessage: SocketLike['onmessage'] = null
  events: NostrEvent[] = []
  id = ''
  close = vi.fn()
  send(raw: string) {
    const [type, data] = JSON.parse(raw)
    if (type === 'REQ') this.id = data
    if (type === 'EVENT') {
      this.events.push(data)
      this.onmessage?.({ data: JSON.stringify(['OK', data.id, true, '']) })
    }
  }
  deliver(event: NostrEvent) {
    this.onmessage?.({ data: JSON.stringify(['EVENT', this.id, event]) })
  }
}
async function open(role: 'send' | 'receive', extra: Partial<MigrationOptions> = {}) {
  const wire = new Wire()
  const states: MigrationState[] = []
  const receive = vi.fn(async (_value: unknown) => {})
  const handle = await startMigration({
    ...options,
    role,
    onReceive: receive,
    createSocket: () => wire,
    ...extra,
    onState(s) {
      states.push(s)
      extra.onState?.(s)
    },
  })
  handles.push(handle)
  wire.onopen?.({})
  return { wire, handle, states, receive }
}

it('does not leave a resend timer when startup crosses the session deadline', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  let now = start
  const receiver = await open('receive', {
    now: () => now,
    onState: () => {
      now = expired
    },
  })
  expect(receiver.states.at(-1)?.phase).toBe('expired')
  expect(receiver.wire.close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects invalid endpoints, invalid clocks, and overwhelmingly repetitive phrases locally', async () => {
  for (const bad of [
    { relays: ['http://invalid'] },
    { now: () => Number.NaN },
    { passphrase: 'a'.repeat(23) + 'bcde' },
  ]) {
    await expect(startMigration({ ...options, ...bad })).rejects.toThrow(
      'Invalid migration options',
    )
  }
})

const wait = (assertion: () => void) => vi.waitFor(assertion, { interval: 5, timeout: 2000 })

async function pair(send: Partial<MigrationOptions> = {}, receive: Partial<MigrationOptions> = {}) {
  const sender = await open('send', send)
  const receiver = await open('receive', receive)
  sender.wire.deliver(receiver.wire.events[0]!)
  await wait(() => expect(sender.wire.events).toHaveLength(1))
  receiver.wire.deliver(sender.wire.events[0]!)
  await wait(() => expect(receiver.states.at(-1)?.phase).toBe('confirm'))
  expect(sender.states.at(-1)?.code).toBe(receiver.states.at(-1)?.code)
  return { sender, receiver }
}

it('honors default socket callbacks and ignores stale events after closing', async () => {
  let socket!: Wire
  vi.stubGlobal(
    'WebSocket',
    class extends Wire {
      constructor() {
        super()
        socket = this
      }
    },
  )
  const handle = await startMigration(options)
  const { onopen, onerror, onclose } = socket
  onopen!({})
  onerror!({})
  onclose!({})
  handle.cancel()
  onopen!({})
  onerror!({})
  onclose!({})
  expect(socket.events).toHaveLength(0)
})

it('discards queued events on cancellation and caps a burst of pending work', async () => {
  const sender = await open('send')
  const receiver = await open('receive')
  for (let i = 0; i < 10; i++) sender.wire.deliver(receiver.wire.events[0]!)
  sender.handle.cancel()
  await new Promise((resolve) => setImmediate(resolve))
  expect(sender.states).toEqual([{ phase: 'waiting' }])
  expect(sender.wire.events).toHaveLength(0)
})

it('ignores malformed envelope data and mismatched request authors, then accepts a valid request', async () => {
  const sender = await open('send')
  const receiver = await open('receive')
  const request = receiver.wire.events[0]!
  const other = generateSecretKey()
  for (const content of [
    '{}',
    JSON.stringify({ v: 1, iv: '0'.repeat(24), data: 'z'.repeat(32) }),
    request.content,
  ]) {
    const { kind, created_at, tags } = request
    sender.wire.deliver(finalizeEvent({ kind, created_at, tags, content }, other))
  }
  sender.wire.deliver(request)
  await wait(() => expect(sender.wire.events).toHaveLength(1))
  expect(sender.states.map((s) => s.phase)).toEqual(['waiting', 'confirm'])
})

it('responds to a replay with the same receipt, keeping a single successful import', async () => {
  let now = start
  const { sender, receiver } = await pair({}, { now: () => now })
  await sender.handle.confirm({ marker: 'roundtrip' })
  const transfer = sender.wire.events.at(-1)!
  receiver.wire.deliver(transfer)
  receiver.wire.deliver(transfer)
  await wait(() => expect(receiver.wire.events).toHaveLength(3))
  expect(receiver.receive).toHaveBeenCalledExactlyOnceWith({ marker: 'roundtrip' })
  expect(receiver.wire.events[2]).toEqual(receiver.wire.events[1])
  now = expired
  receiver.wire.deliver(transfer)
  expect(receiver.states.at(-1)?.phase).toBe('done')
  expect(receiver.wire.close).toHaveBeenCalledOnce()
})

it('retries after an asynchronous publishing failure without exposing it in state', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  vi.spyOn(RelayClient.prototype, 'publish').mockRejectedValueOnce(new Error('offline'))
  const receiver = await open('receive')
  expect(receiver.wire.events).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(500)
  expect(receiver.wire.events).toHaveLength(1)
  expect(receiver.states).toEqual([{ phase: 'waiting' }])
})

it.each(['decrypt', 'digest', 'encrypt'] as const)(
  'expires while waiting for asynchronous %s',
  async (operation) => {
    let now = start
    const sender = await open('send', { now: () => now })
    const receiver = await open('receive')
    const method = crypto.subtle[operation].bind(crypto.subtle) as (
      ...args: unknown[]
    ) => Promise<ArrayBuffer>
    vi.spyOn(crypto.subtle, operation).mockImplementationOnce((...args: unknown[]) => {
      now = expired
      return method(...args)
    })
    sender.wire.deliver(receiver.wire.events[0]!)
    await wait(() => expect(sender.states.at(-1)?.phase).toBe('expired'))
    expect(sender.wire.events).toHaveLength(0)
  },
)

it.each(['oversize', 'cancel'] as const)(
  'stops a failed transfer without publishing a partial event (%s)',
  async (fault) => {
    const { sender } = await pair()
    const encrypt = vi.spyOn(crypto.subtle, 'encrypt')
    if (fault === 'oversize') encrypt.mockResolvedValueOnce(new ArrayBuffer(130_100))
    else
      encrypt.mockImplementationOnce(async () => {
        sender.handle.cancel()
        throw new Error('private diagnostic')
      })
    await expect(sender.handle.confirm({ data: true })).rejects.toThrow('Migration failed')
    expect(sender.states.at(-1)?.phase).toBe(fault === 'oversize' ? 'error' : 'transferring')
    expect(sender.wire.events).toHaveLength(1)
  },
)

it('discards a transfer if the sender is closed before encryption finishes', async () => {
  const { sender } = await pair()
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
  vi.spyOn(crypto.subtle, 'encrypt').mockImplementationOnce(async (...args) => {
    const encrypted = await encrypt(...args)
    sender.handle.cancel()
    return encrypted
  })
  await sender.handle.confirm({ data: true })
  expect(sender.wire.events).toHaveLength(1)
})

it.each(['approval', 'import', 'receipt', 'publish'] as const)(
  'suppresses late notifications when cancelled during %s',
  async (stage) => {
    const onReceive = vi.fn(async () => {
      if (stage === 'import') {
        receiver.handle.cancel()
        throw new Error('cancelled')
      }
      if (stage === 'receipt') {
        const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
        vi.spyOn(crypto.subtle, 'encrypt').mockImplementationOnce(async (...args) => {
          const encrypted = await encrypt(...args)
          receiver.handle.cancel()
          return encrypted
        })
      }
    })
    const { sender, receiver } = await pair(
      {},
      {
        onState(s) {
          if (s.phase === 'transferring' && stage === 'approval') receiver.handle.cancel()
        },
        onReceive,
      },
    )
    await sender.handle.confirm({ data: true })
    if (stage === 'publish')
      vi.spyOn(RelayClient.prototype, 'publish').mockImplementationOnce(async () => {
        receiver.handle.cancel()
        return { relay: '', ok: false, message: 'closed' }
      })
    receiver.wire.deliver(sender.wire.events.at(-1)!)
    await wait(() => expect(receiver.wire.close).toHaveBeenCalledOnce())
    expect(receiver.states.at(-1)?.phase).toBe('transferring')
    expect(onReceive).toHaveBeenCalledTimes(stage === 'approval' ? 0 : 1)
  },
)

it('does not start import if the local deadline passes while opening the inner message', async () => {
  let now = start
  const { sender, receiver } = await pair({}, { now: () => now })
  await sender.handle.confirm({ data: true })
  const { decrypt } = await vi.importActual<typeof nip44>('nostr-tools/nip44')
  vi.mocked(nip44.decrypt).mockImplementationOnce((...args) => {
    const value = decrypt(...args)
    now = expired
    return value
  })
  receiver.wire.deliver(sender.wire.events.at(-1)!)
  await wait(() => expect(receiver.states.at(-1)?.phase).toBe('expired'))
  expect(receiver.receive).not.toHaveBeenCalled()
})

it('expires on an idle timer tick without retransmitting a stale request', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  let now = start
  const receiver = await open('receive', { now: () => now })
  now = expired
  await vi.advanceTimersByTimeAsync(500)
  expect(receiver.states.at(-1)?.phase).toBe('expired')
  expect(receiver.wire.events).toHaveLength(1)
  expect(vi.getTimerCount()).toBe(0)
})
