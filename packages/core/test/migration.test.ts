import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from '../../../apps/relay/test/websocket-fixture'
import { startRelay, type RunningRelay } from '../../../apps/relay/src/server'
import { SqliteEventStore } from '../../../apps/relay/src/store'
import * as nostrPure from 'nostr-tools/pure'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import * as nip44 from 'nostr-tools/nip44'
import { startMigration, type MigrationHandle, type MigrationOptions, type MigrationState } from '../src/migration'
import type { SocketLike } from '../src/relay-client'

vi.mock('nostr-tools/pure', { spy: true })

const passphrase = '随机 migration 海豚 telescope 2026!'
const handles: MigrationHandle[] = []
const relays: RunningRelay[] = []
const wires: string[] = []
const pause = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms))
async function setup() {
  const store = new SqliteEventStore(':memory:')
  const relay = await startRelay({ store, host: '127.0.0.1', port: 0, eventsPerMinute: 10000 })
  relays.push(relay)
  return { relay, store }
}
function socketFactory(filter?: (raw: string, direction: 'in' | 'out') => string | undefined) {
  return (url: string): SocketLike => {
    const ws = new WebSocket(url)
    const socket: SocketLike = {
      onopen: null, onclose: null, onerror: null, onmessage: null,
      send(raw) {
        wires.push(raw)
        const result = filter ? filter(raw, 'out') : raw
        if (result !== undefined) ws.send(result)
      },
      close: () => { ws.close() },
    }
    ws.on('open', () => socket.onopen?.({}))
    ws.on('close', () => socket.onclose?.({}))
    ws.on('error', () => socket.onerror?.({}))
    ws.on('message', data => {
      const result = filter ? filter(String(data), 'in') : String(data)
      if (result !== undefined) socket.onmessage?.({ data: result })
    })
    return socket
  }
}
async function device(relay: RunningRelay, role: 'send' | 'receive', extra: Partial<MigrationOptions> = {}) {
  const states: MigrationState[] = []
  const received = vi.fn(async (_payload: unknown) => {})
  const handle = await startMigration({
    role, passphrase, relays: [relay.url], iterations: 1,
    createSocket: socketFactory(), onState: s => states.push(s), onReceive: received,
    ...extra,
  })
  handles.push(handle)
  return { handle, states, received }
}
async function paired(extraSend: Partial<MigrationOptions> = {}, extraReceive: Partial<MigrationOptions> = {}) {
  const { relay, store } = await setup()
  const sender = await device(relay, 'send', extraSend)
  const receiver = await device(relay, 'receive', extraReceive)
  await vi.waitFor(() => {
    expect(sender.states.at(-1)?.phase).toBe('confirm')
    expect(receiver.states.at(-1)?.phase).toBe('confirm')
  }, { timeout: 4000 })
  return { sender, receiver, relay, store }
}
afterEach(async () => {
  for (const handle of handles.splice(0)) handle.cancel()
  for (const relay of relays.splice(0)) await relay.close()
  wires.length = 0
})

describe('migration input', () => {
  it.each(['short', 'a'.repeat(16), 'abcd'.repeat(8), 'a'.repeat(256) + 'bcde', '😀'.repeat(15)])('rejects weak or out of range passphrase %s', async bad => {
    await expect(startMigration({ role: 'send', passphrase: bad, relays: ['ws://invalid'], createSocket: () => { throw new Error('offline') }, iterations: 1, onState: () => {} })).rejects.toThrow('Invalid migration options')
  })
  it('counts Unicode codepoints rather than UTF-16 units', async () => {
    await expect(startMigration({ role: 'send', passphrase: '😀😁😂😃😀😁😂😃😀😁😂😃😀😁😂', relays: ['ws://invalid'], iterations: 1, createSocket: () => { throw new Error('offline') }, onState: () => {} })).rejects.toThrow('Invalid migration options')
  })
  it('pins production PBKDF2 and refuses reduced iteration overrides outside tests', async () => {
    const original = process.env.VITEST
    process.env.VITEST = 'false'
    try {
      await expect(startMigration({ role: 'send', passphrase, relays: ['ws://invalid'], iterations: 1, onState: () => {} })).rejects.toThrow('Invalid migration options')
    } finally { process.env.VITEST = original }
    const derive = vi.spyOn(crypto.subtle, 'deriveBits')
    const { relay } = await setup()
    const a = await device(relay, 'send', { iterations: undefined })
    try {
      expect(derive.mock.calls.some(([params]) => typeof params === 'object' && 'iterations' in params && params.iterations === 600000)).toBe(true)
    } finally { a.handle.cancel(); derive.mockRestore() }
  })
})

describe('migration over a real ephemeral loopback relay', () => {
  it('matches codes without exposing payload before old-device confirmation; imports exactly once and ACKs', async () => {
    const { sender, receiver, store } = await paired()
    expect(sender.states.at(-1)?.code).toMatch(/^\d{6}$/)
    expect(receiver.states.at(-1)?.code).toBe(sender.states.at(-1)?.code)
    await pause(1100)
    expect(receiver.received).not.toHaveBeenCalled()
    await expect(receiver.handle.confirm({ unsafe: true })).rejects.toThrow('Invalid migration state')
    const payload = { identity: 'synthetic-private-identity', contacts: ['Alice'], settings: { locale: 'zh' } }
    await sender.handle.confirm(payload)
    await vi.waitFor(() => expect(sender.states.at(-1)?.phase).toBe('done'))
    expect(receiver.received).toHaveBeenCalledExactlyOnceWith(payload)
    expect(receiver.states.some(s => s.phase === 'done')).toBe(true)
    expect(wires.join('')).not.toContain('synthetic-private-identity')
    const events = wires.map(w => JSON.parse(w)).filter(w => w[0] === 'EVENT').map(w => w[1])
    expect(events.length).toBeGreaterThan(3)
    expect(events.every(e => e.kind === 21059 && e.tags.length === 1 && e.tags[0][0] === 'd')).toBe(true)
    expect(new Set(events.map(e => e.pubkey)).size).toBe(2)
    expect(await store.query([{ kinds: [21059] }], 100)).toEqual([])
  })
  it('different passphrases never pair or import', async () => {
    const { relay } = await setup()
    const sender = await device(relay, 'send')
    const receiver = await device(relay, 'receive', { passphrase: passphrase + 'wrong' })
    await pause(1200)
    expect(sender.states.at(-1)?.phase).toBe('waiting')
    expect(receiver.states.at(-1)?.phase).toBe('waiting')
    expect(receiver.received).not.toHaveBeenCalled()
  })
  it('normalizes NFKC without trimming', async () => {
    const { sender, receiver } = await paired({ passphrase: 'ＡＢＣＤ migration telescope !' }, { passphrase: 'ABCD migration telescope !' })
    expect(sender.states.at(-1)?.code).toBe(receiver.states.at(-1)?.code)
    sender.handle.cancel(); receiver.handle.cancel()
    const { relay } = await setup()
    const a = await device(relay, 'send', { passphrase: ' ' + passphrase })
    const b = await device(relay, 'receive')
    await pause(1100)
    expect(a.states.at(-1)?.phase).toBe('waiting')
    expect(b.states.at(-1)?.phase).toBe('waiting')
  })
  it('ignores signature tampering and oversized inbound frames', async () => {
    const { relay } = await setup()
    const sender = await device(relay, 'send', { createSocket: socketFactory((raw, direction) => {
      if (direction !== 'in') return raw
      const msg = JSON.parse(raw)
      if (msg[0] === 'EVENT') {
        msg[2].content = '00'.repeat(300000)
        return JSON.stringify(msg)
      }
      return raw
    }) })
    const receiver = await device(relay, 'receive')
    await pause(1200)
    expect(sender.states.at(-1)?.phase).toBe('waiting')
    expect(receiver.received).not.toHaveBeenCalled()
  })
  it('uses local nonrenewable expiry even when remote timestamps are backdated', async () => {
    let now = Date.now()
    const backdated = now - 1000
    const { sender, receiver, relay } = await paired({ now: () => backdated }, { now: () => now })
    now += 600001
    await sender.handle.confirm({ synthetic: true })
    await vi.waitFor(() => expect(receiver.states.at(-1)?.phase).toBe('expired'))
    expect(receiver.received).not.toHaveBeenCalled()
    sender.handle.cancel()
    await vi.waitFor(() => expect(relay.connections).toBe(0))
  })
  it('cancel during asynchronous confirm prevents secret publication', async () => {
    const { sender, receiver, relay } = await paired()
    const pending = sender.handle.confirm({ synthetic: 'must-not-send' })
    sender.handle.cancel()
    await pending
    await pause(100)
    expect(receiver.received).not.toHaveBeenCalled()
    receiver.handle.cancel()
    await vi.waitFor(() => expect(relay.connections).toBe(0))
  })
  it('cancel during asynchronous import suppresses subsequent ACK and state callbacks', async () => {
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const importing = vi.fn(async () => { await gate })
    const { sender, receiver } = await paired({}, { onReceive: importing })
    await sender.handle.confirm({ synthetic: true })
    await vi.waitFor(() => expect(importing).toHaveBeenCalledTimes(1))
    receiver.handle.cancel()
    const count = receiver.states.length
    release()
    await pause(1100)
    expect(receiver.states).toHaveLength(count)
    expect(sender.states.at(-1)?.phase).toBe('transferring')
  })
  it('rejects signed decrypted-envelope attacks without poisoning the later valid transfer', async () => {
    const attackKey = generateSecretKey()
    const password = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveBits'])
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode('friday:device-migration:v1'), iterations: 1 }, password, 512))
    const aes = await crypto.subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, ['encrypt', 'decrypt'])
    const bytes = (s: string) => Uint8Array.from(s.match(/../g)!, x => Number.parseInt(x, 16))
    const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
    const { sender, receiver } = await paired()
    const signedOffer = wires.map(w => JSON.parse(w)).filter(w => w[0] === 'EVENT').find(w => w[1].pubkey !== wires.map(w => JSON.parse(w)).find(w => w[0] === 'EVENT')![1].pubkey)![1]
    const envelope = JSON.parse(signedOffer.content)
    const aad = new TextEncoder().encode('friday:device-migration:v1:' + signedOffer.tags[0][1])
    const handshake = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(envelope.iv), additionalData: aad }, aes, bytes(envelope.data))))
    const actualReceiver = wires.map(w => JSON.parse(w)).find(w => w[0] === 'EVENT')![1].pubkey
    expect(handshake.receiver).toBe(actualReceiver)
    const binding = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(['friday:device-migration:v1', signedOffer.tags[0][1], handshake.receiver, handshake.rn, handshake.at, handshake.sender, handshake.sn])))))
    const maliciousInner = nip44.encrypt(JSON.stringify({ v: 1, transcript: binding, payload: { synthetic: 'attacker' } }), nip44.getConversationKey(attackKey, handshake.receiver))
    const { RelayClient } = await import('../src/relay-client')
    const client = new RelayClient(relays.at(-1)!.url, { createSocket: socketFactory() })
    client.connect()
    try {
      await vi.waitFor(() => expect(client.status).toBe('open'))
      const cases = [
        { v: 1, type: 'transfer', transcript: binding, ciphertext: maliciousInner },
        { v: 1, type: 'transfer', transcript: binding, ciphertext: maliciousInner, extra: true },
        { ...handshake, sn: '0'.repeat(32) },
        { ...handshake, receiver: '0'.repeat(64) },
      ]
      for (const message of cases) {
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, aes, new TextEncoder().encode(JSON.stringify(message)))
        const event = finalizeEvent({ kind: 21059, created_at: Math.floor(Date.now() / 1000), tags: signedOffer.tags, content: JSON.stringify({ v: 1, iv: hex(iv), data: hex(new Uint8Array(cipher)) }) }, attackKey)
        await client.publish(event)
      }
      await pause(100)
      expect(receiver.received).not.toHaveBeenCalled()
      await sender.handle.confirm({ synthetic: 'valid-after-attacks' })
      await vi.waitFor(() => expect(sender.states.at(-1)?.phase).toBe('done'))
      expect(receiver.received).toHaveBeenCalledExactlyOnceWith({ synthetic: 'valid-after-attacks' })
    } finally { client.close() }
  })
  it('rejects unknown encrypted fields from the legitimate negotiated sender', async () => {
    const captures: Uint8Array[] = []
    const actual = (await vi.importActual<typeof nostrPure>('nostr-tools/pure')).finalizeEvent
    const sign = vi.spyOn(nostrPure, 'finalizeEvent')
    sign.mockImplementation((template, key) => {
      captures.push(key.slice())
      return actual(template, key)
    })
    let pair: Awaited<ReturnType<typeof paired>>
    try { pair = await paired() } finally { sign.mockRestore() }
    const { sender, receiver, relay } = pair
    const senderKey = captures.find(key => nostrPure.getPublicKey(key) !== nostrPure.getPublicKey(captures[0]!))!
    const senderEvent = wires.map(w => JSON.parse(w)).find(w => w[0] === 'EVENT' && w[1].pubkey === nostrPure.getPublicKey(senderKey))![1]
    const password = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveBits'])
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode('friday:device-migration:v1'), iterations: 1 }, password, 512))
    const aes = await crypto.subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, ['encrypt', 'decrypt'])
    const bytes = (s: string) => Uint8Array.from(s.match(/../g)!, x => Number.parseInt(x, 16))
    const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
    const aad = new TextEncoder().encode('friday:device-migration:v1:' + senderEvent.tags[0][1])
    const env = JSON.parse(senderEvent.content)
    const ex = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(env.iv), additionalData: aad }, aes, bytes(env.data))))
    const transcript = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(['friday:device-migration:v1', senderEvent.tags[0][1], ex.receiver, ex.rn, ex.at, ex.sender, ex.sn])))))
    const { RelayClient } = await import('../src/relay-client')
    const attacker = new RelayClient(relay.url, { createSocket: socketFactory() })
    attacker.connect()
    try {
      await vi.waitFor(() => expect(attacker.status).toBe('open'))
      const inner = nip44.encrypt(JSON.stringify({ v: 1, transcript, payload: { synthetic: 'forbidden' } }), nip44.getConversationKey(senderKey, ex.receiver))
      const innerBad = nip44.encrypt(JSON.stringify({ v: 1, transcript: '0'.repeat(64), payload: { synthetic: 'forbidden' } }), nip44.getConversationKey(senderKey, ex.receiver))
      for (const value of [
        { v: 1, type: 'transfer', transcript, ciphertext: inner, unknown: true },
        { v: 1, type: 'transfer', transcript: '0'.repeat(64), ciphertext: inner },
        { v: 1, type: 'transfer', transcript, ciphertext: innerBad },
      ]) {
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, aes, new TextEncoder().encode(JSON.stringify(value)))
        await attacker.publish(finalizeEvent({ kind: 21059, created_at: Math.floor(Date.now() / 1000), tags: senderEvent.tags, content: JSON.stringify({ v: 1, iv: hex(iv), data: hex(new Uint8Array(data)) }) }, senderKey))
      }
      await pause(100)
      expect(receiver.received).not.toHaveBeenCalled()
      await sender.handle.confirm({ synthetic: 'valid' })
      await vi.waitFor(() => expect(sender.states.at(-1)?.phase).toBe('done'))
      expect(receiver.received).toHaveBeenCalledExactlyOnceWith({ synthetic: 'valid' })
    } finally { attacker.close(); captures.forEach(key => key.fill(0)) }
  })
  it('only locks the first receiver and never switches code or recipient', async () => {
    const { sender, receiver, relay } = await paired()
    const firstCode = sender.states.at(-1)?.code
    const other = await device(relay, 'receive')
    await pause(700)
    expect(other.states.at(-1)?.phase).toBe('waiting')
    expect(sender.states.at(-1)?.code).toBe(firstCode)
    await sender.handle.confirm({ synthetic: 'first-only' })
    await vi.waitFor(() => expect(sender.states.at(-1)?.phase).toBe('done'))
    expect(receiver.received).toHaveBeenCalledExactlyOnceWith({ synthetic: 'first-only' })
    expect(other.received).not.toHaveBeenCalled()
  })
  it('expires waiting sessions and closes both connections without remote messages', async () => {
    let now = Date.now()
    const { relay } = await setup()
    const a = await device(relay, 'send', { now: () => now })
    const b = await device(relay, 'receive', { now: () => now, passphrase: passphrase + 'different' })
    now += 600001
    await vi.waitFor(() => expect(a.states.at(-1)?.phase).toBe('expired'))
    await vi.waitFor(() => expect(b.states.at(-1)?.phase).toBe('expired'))
    await vi.waitFor(() => expect(relay.connections).toBe(0))
  })
  it('fails closed after an import callback rejection and never retries importing', async () => {
    const onReceive = vi.fn(async () => { throw new Error('synthetic import failure') })
    const { sender, receiver } = await paired({}, { onReceive })
    await sender.handle.confirm({ synthetic: true })
    await vi.waitFor(() => expect(receiver.states.at(-1)?.phase).toBe('error'))
    await pause(700)
    expect(onReceive).toHaveBeenCalledTimes(1)
    expect(sender.states.at(-1)?.phase).toBe('transferring')
  })
  it('rejects oversize JSON and permits a valid retry after local validation', async () => {
    const { sender, receiver } = await paired()
    await expect(sender.handle.confirm({ synthetic: 'x'.repeat(50000) })).rejects.toThrow('Invalid migration payload')
    expect(sender.states.at(-1)?.phase).toBe('confirm')
    await sender.handle.confirm({ synthetic: 'small' })
    await vi.waitFor(() => expect(sender.states.at(-1)?.phase).toBe('done'))
    expect(receiver.received).toHaveBeenCalledExactlyOnceWith({ synthetic: 'small' })
  })
  it('recovers a lost offer even if sender confirms before receiver has the code', async () => {
    const { relay } = await setup()
    let drop = true
    const sender = await device(relay, 'send')
    const receiver = await device(relay, 'receive', { createSocket: socketFactory((raw, direction) => {
      const message = JSON.parse(raw)
      if (direction === 'in' && message[0] === 'EVENT' && drop) {
        const own = wires.map(w => JSON.parse(w)).find(w => w[0] === 'EVENT')![1].pubkey
        if (message[2].pubkey !== own) { drop = false; return undefined }
      }
      return raw
    }) })
    await vi.waitFor(() => expect(sender.states.at(-1)?.phase).toBe('confirm'))
    expect(receiver.states.at(-1)?.phase).toBe('waiting')
    await sender.handle.confirm({ synthetic: 'early-confirm' })
    await vi.waitFor(() => expect(sender.states.at(-1)?.phase).toBe('done'), { timeout: 3000 })
    expect(receiver.received).toHaveBeenCalledExactlyOnceWith({ synthetic: 'early-confirm' })
  })
  it('retries lost offer, transfer, ACK using one exchange and imports once', async () => {
    let stage: 'offer' | 'transfer' = 'offer'
    const dropped = new Set<string>()
    let firstTransfer = ''
    let imported = false
    let senderPubkey = ''
    const senderFactory = socketFactory((raw, direction) => {
      const msg = JSON.parse(raw)
      if (direction === 'out' && msg[0] === 'EVENT') {
        senderPubkey = msg[1].pubkey
        if (stage === 'transfer') firstTransfer ||= raw
      }
      if (direction === 'in' && msg[0] === 'EVENT' && imported && msg[2].pubkey !== senderPubkey && !dropped.has('ack')) {
        dropped.add('ack'); return undefined
      }
      return raw
    })
    const receiverFactory = socketFactory((raw, direction) => {
      const msg = JSON.parse(raw)
      if (direction === 'in' && msg[0] === 'EVENT' && msg[2].pubkey === senderPubkey && !dropped.has(stage)) {
        dropped.add(stage); return undefined
      }
      return raw
    })
    const receive = vi.fn(async () => { imported = true })
    const { sender, receiver } = await paired({ createSocket: senderFactory }, { createSocket: receiverFactory, onReceive: receive })
    const initialCode = sender.states.at(-1)?.code
    stage = 'transfer'
    await sender.handle.confirm({ synthetic: 'retry' })
    await vi.waitFor(() => expect(sender.states.at(-1)?.phase).toBe('done'), { timeout: 8000 })
    expect(receive).toHaveBeenCalledExactlyOnceWith({ synthetic: 'retry' })
    expect(dropped).toEqual(new Set(['offer', 'transfer', 'ack']))
    expect(sender.states.filter(s => s.phase === 'confirm')).toHaveLength(1)
    expect(receiver.states.filter(s => s.phase === 'confirm')).toHaveLength(1)
    expect(receiver.states.find(s => s.phase === 'confirm')?.code).toBe(initialCode)
    expect(wires.filter(raw => raw === firstTransfer).length).toBeGreaterThan(1)
  })
})
