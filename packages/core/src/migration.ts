import * as nip44 from 'nostr-tools/nip44'
import { finalizeEvent, generateSecretKey, verifyEvent, type NostrEvent } from 'nostr-tools/pure'
import { identityFromSecretKey } from './identity'
import { RelayClient, defaultSocketFactory, type RelayClientOptions, type SocketFactory, type SocketLike } from './relay-client'

export interface MigrationState {
  phase: 'waiting' | 'confirm' | 'transferring' | 'done' | 'expired' | 'error'
  code?: string
}
export interface MigrationOptions {
  role: 'send' | 'receive'
  passphrase: string
  relays: string[]
  createSocket?: SocketFactory
  /** Only transport backoff/publish timeout fields are used; AUTH signing is never inherited. */
  relayOptions?: RelayClientOptions
  /** Local clock in milliseconds; never derived from a received event. */
  now?: () => number
  /** TEST ONLY: accepted only when process.env.VITEST === 'true'. Production always uses 600000. */
  iterations?: number
  onState: (state: MigrationState) => void
  /** Called once per handle. Persist only after validating your application payload schema. */
  onReceive?: (payload: unknown) => Promise<void>
}
export interface MigrationHandle {
  /** Old device only, after the user manually compares the displayed codes. Payload must be JSON, <=48KiB. */
  confirm(payload: unknown): Promise<void>
  /** Synchronous teardown. Does not undo an already-started application import callback. */
  cancel(): void
}

/** Not a PAKE: recorded traffic permits offline dictionary guesses. Use a long, random, one-time passphrase. */
export const MIGRATION_PASSPHRASE_WARNING = '请使用长且随机的一次性口令；此协议不是 PAKE，录制的密文存在离线字典猜测风险。'
const KIND = 21059
const TTL = 600000
const MAX_FRAME = 256 * 1024
const MAX_PAYLOAD = 48 * 1024
const DOMAIN = 'friday:device-migration:v1'
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
function unhex(s: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})+$/.test(s)) throw new Error('Invalid migration message')
  return Uint8Array.from(s.match(/../g)!, b => Number.parseInt(b, 16))
}
const random = (length: number) => hex(crypto.getRandomValues(new Uint8Array(length)))
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return record(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k))
}
const isHex = (value: unknown, size: number): value is string => typeof value === 'string' && value.length === size && /^[0-9a-f]+$/.test(value)
interface Exchange { v: 1; type: 'offer'; receiver: string; rn: string; at: number; sender: string; sn: string }
interface Request { v: 1; type: 'request'; receiver: string; rn: string; at: number }
function request(value: unknown): value is Request {
  return exact(value, ['v', 'type', 'receiver', 'rn', 'at']) && value.v === 1 && value.type === 'request' &&
    isHex(value.receiver, 64) && isHex(value.rn, 32) && Number.isSafeInteger(value.at)
}
function offer(value: unknown): value is Exchange {
  return exact(value, ['v', 'type', 'receiver', 'rn', 'at', 'sender', 'sn']) && value.v === 1 && value.type === 'offer' &&
    isHex(value.receiver, 64) && isHex(value.sender, 64) && value.sender !== value.receiver && isHex(value.rn, 32) &&
    isHex(value.sn, 32) && Number.isSafeInteger(value.at)
}
function transcript(room: string, exchange: Exchange): string {
  return JSON.stringify([DOMAIN, room, exchange.receiver, exchange.rn, exchange.at, exchange.sender, exchange.sn])
}
async function digest(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}
function normalizedPassphrase(value: string): string {
  const text = value.normalize('NFKC') // deliberately no trim
  const chars = Array.from(text)
  if (chars.length < 16 || chars.length > 256 || new Set(chars).size < 4) throw new Error('Invalid migration options')
  // Reject obvious short repeated units and overwhelmingly repeated characters.
  for (let length = 1; length <= Math.min(16, Math.floor(chars.length / 2)); length++) {
    if (chars.every((char, i) => char === chars[i % length])) throw new Error('Invalid migration options')
  }
  const counts = new Map<string, number>()
  for (const char of chars) counts.set(char, (counts.get(char) ?? 0) + 1)
  if (Math.max(...counts.values()) > chars.length * 0.8) throw new Error('Invalid migration options')
  return text
}

export async function startMigration(opts: MigrationOptions): Promise<MigrationHandle> {
  if (!opts || typeof opts.passphrase !== 'string' || !['send', 'receive'].includes(opts.role) ||
    !Array.isArray(opts.relays) || opts.relays.length < 1 || opts.relays.length > 8 ||
    opts.relays.some(url => typeof url !== 'string' || url.length > 2048 || !/^wss?:\/\//.test(url)) ||
    typeof opts.onState !== 'function' || (opts.role === 'receive' && typeof opts.onReceive !== 'function')) {
    throw new Error('Invalid migration options')
  }
  const passphrase = normalizedPassphrase(opts.passphrase)
  const test = typeof process !== 'undefined' && process.env?.VITEST === 'true'
  if (opts.iterations !== undefined && (!test || !Number.isSafeInteger(opts.iterations) || opts.iterations < 1 || opts.iterations > 600000)) {
    throw new Error('Invalid migration options')
  }
  const now = opts.now ?? Date.now
  const started = now()
  if (!Number.isSafeInteger(started)) throw new Error('Invalid migration options')
  const deadline = started + TTL
  const passwordKey = await crypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveBits'])
  const bits = new Uint8Array(await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(DOMAIN), iterations: opts.iterations ?? 600000,
  }, passwordKey, 512))
  const room = hex(bits.slice(0, 32))
  const key = await crypto.subtle.importKey('raw', bits.slice(32), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
  bits.fill(0)
  const identity = identityFromSecretKey(generateSecretKey())
  const ownRequest: Request = { v: 1, type: 'request', receiver: identity.pubkey, rn: random(16), at: started }
  let active = true
  let phase: MigrationState['phase'] = 'waiting'
  let exchange: Exchange | undefined
  let binding = ''
  let code: string | undefined
  let approved = false
  let imported = false
  let sendBusy = false
  let queued = 0
  let tail = Promise.resolve()
  let latest: NostrEvent | undefined
  let cachedOffer: NostrEvent | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  const clients: RelayClient[] = []
  const subscriptions: { close(): void }[] = []
  const stop = () => {
    if (!active) return
    active = false
    clearInterval(timer)
    for (const subscription of subscriptions) subscription.close()
    for (const client of clients) client.close()
    latest = undefined
    cachedOffer = undefined
    identity.secretKey.fill(0)
  }
  const state = (next: MigrationState['phase']) => {
    if (!active || phase === next) return
    phase = next
    try { opts.onState(code === undefined ? { phase } : { phase, code }) } catch { /* caller errors never leak */ }
  }
  const alive = () => {
    if (!active) return false
    if (now() >= deadline || now() < started) {
      if (!imported) state('expired')
      stop()
      return false
    }
    return true
  }
  const broadcast = (event: NostrEvent | undefined) => {
    if (!event || !alive()) return
    for (const client of clients) void client.publish(event).catch(() => {})
  }
  async function encrypt(value: unknown): Promise<NostrEvent | undefined> {
    if (!alive()) return
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(DOMAIN + ':' + room) }, key, encoder.encode(JSON.stringify(value)))
    if (!alive()) return
    const content = JSON.stringify({ v: 1, iv: hex(iv), data: hex(new Uint8Array(data)) })
    if (content.length > MAX_FRAME - 2048) throw new Error('Invalid migration payload')
    return finalizeEvent({ kind: KIND, created_at: Math.floor(now() / 1000), tags: [['d', room]], content }, identity.secretKey)
  }
  async function installExchange(value: Exchange) {
    exchange = value // claim synchronously, before digest await
    const hash = await digest(transcript(room, value))
    if (!alive()) return
    binding = hex(hash)
    code = String(((hash[0]! * 16777216 + hash[1]! * 65536 + hash[2]! * 256 + hash[3]!) >>> 0) % 1000000).padStart(6, '0')
    state('confirm')
  }
  async function incoming(raw: NostrEvent): Promise<void> {
    if (!alive()) return
    // Drop SDK signature-cache symbols by re-parsing the signed wire fields.
    const event: NostrEvent = JSON.parse(JSON.stringify(raw))
    if (!exact(event, ['id', 'pubkey', 'created_at', 'kind', 'tags', 'content', 'sig']) || event.kind !== KIND ||
      !isHex(event.id, 64) || !isHex(event.pubkey, 64) || !isHex(event.sig, 128) || typeof event.content !== 'string' ||
      event.content.length > MAX_FRAME - 2048 || !Number.isSafeInteger(event.created_at) ||
      event.created_at * 1000 < started - TTL || event.created_at * 1000 > now() + 30000 ||
      !Array.isArray(event.tags) || event.tags.length !== 1 || !Array.isArray(event.tags[0]) ||
      event.tags[0].length !== 2 || event.tags[0][0] !== 'd' || event.tags[0][1] !== room || !verifyEvent(event) || event.pubkey === identity.pubkey) return
    const envelope: unknown = JSON.parse(event.content)
    if (!exact(envelope, ['v', 'iv', 'data']) || envelope.v !== 1 || !isHex(envelope.iv, 24) ||
      typeof envelope.data !== 'string' || envelope.data.length < 32 || envelope.data.length > MAX_FRAME - 4096) return
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(envelope.iv), additionalData: encoder.encode(DOMAIN + ':' + room) }, key, unhex(envelope.data))
    if (!alive()) return
    const message: unknown = JSON.parse(decoder.decode(plaintext))
    if (opts.role === 'send' && request(message)) {
      if (event.pubkey !== message.receiver || message.at < started - TTL || message.at > now() + 30000 || now() - message.at >= TTL) return
      if (exchange) {
        if (message.receiver === exchange.receiver && message.rn === exchange.rn && message.at === exchange.at) {
          broadcast(cachedOffer)
          if (latest && latest !== cachedOffer) broadcast(latest)
        }
        return
      }
      await installExchange({ ...message, type: 'offer', sender: identity.pubkey, sn: random(16) })
      if (!alive()) return
      cachedOffer = await encrypt(exchange)
      if (cachedOffer && !approved) { latest = cachedOffer; broadcast(latest) }
      return
    }
    if (opts.role === 'receive' && offer(message)) {
      if (event.pubkey !== message.sender || message.receiver !== ownRequest.receiver || message.rn !== ownRequest.rn || message.at !== ownRequest.at) return
      if (exchange) return // no renegotiation, including malicious changed sender nonce
      await installExchange(message)
      return
    }
    if (!exchange || !binding || !record(message) || message.v !== 1 || message.transcript !== binding) return
    if (opts.role === 'send' && exact(message, ['v', 'type', 'transcript']) && message.type === 'ack' &&
      event.pubkey === exchange.receiver && approved && phase === 'transferring') {
      state('done'); stop(); return
    }
    if (opts.role !== 'receive' || event.pubkey !== exchange.sender || message.type !== 'transfer' ||
      !exact(message, ['v', 'type', 'transcript', 'ciphertext']) || typeof message.ciphertext !== 'string' || message.ciphertext.length > 100000) return
    // The shared receive queue awaits the complete import before dispatching any replay.
    if (imported) { broadcast(latest); return }
    const inner: unknown = JSON.parse(nip44.decrypt(message.ciphertext, nip44.getConversationKey(identity.secretKey, exchange.sender)))
    if (!exact(inner, ['v', 'transcript', 'payload']) || inner.v !== 1 || inner.transcript !== binding) return
    if (!alive()) return
    state('transferring')
    if (!alive()) return
    try {
      await opts.onReceive!(inner.payload)
    } catch {
      if (alive()) { state('error'); stop() }
      return
    }
    if (!alive()) return
    imported = true
    latest = await encrypt({ v: 1, type: 'ack', transcript: binding })
    if (latest && alive()) { broadcast(latest); state('done') }
    // Retain a bounded ACK responder until the original deadline, so lost ACKs are retried.
  }
  const underlying = opts.createSocket ?? defaultSocketFactory
  const createSocket: SocketFactory = url => {
    const socket = underlying(url)
    const wrapped: SocketLike = {
      onopen: null, onclose: null, onerror: null, onmessage: null,
      send: data => { if (active && data.length <= MAX_FRAME && encoder.encode(data).length <= MAX_FRAME) socket.send(data) },
      close: () => {
        socket.onopen = null; socket.onclose = null; socket.onerror = null; socket.onmessage = null
        socket.close()
      },
    }
    socket.onopen = event => { if (active) wrapped.onopen?.(event) }
    socket.onclose = event => { if (active) wrapped.onclose?.(event) }
    socket.onerror = event => { if (active) wrapped.onerror?.(event) }
    socket.onmessage = event => {
      if (!alive()) return
      const raw = String(event.data)
      if (raw.length <= MAX_FRAME && encoder.encode(raw).length <= MAX_FRAME) wrapped.onmessage?.({ data: raw })
    }
    return wrapped
  }
  for (const url of new Set(opts.relays)) {
    const client = new RelayClient(url, {
      createSocket, minBackoffMs: opts.relayOptions?.minBackoffMs, maxBackoffMs: opts.relayOptions?.maxBackoffMs,
      publishTimeoutMs: opts.relayOptions?.publishTimeoutMs ?? 4000,
    })
    clients.push(client)
    subscriptions.push(client.subscribe([{ kinds: [KIND], '#d': [room], limit: 0 }], {
      onEvent: event => {
        if (!alive() || queued >= 8) return
        queued++
        tail = tail.then(() => incoming(event)).catch(() => { /* invalid network messages: silent fixed rejection */ }).finally(() => { queued-- })
      },
    }))
    client.connect()
  }
  try { opts.onState({ phase: 'waiting' }) } catch { /* no logs */ }
  if (opts.role === 'receive') {
    latest = await encrypt(ownRequest)
    broadcast(latest)
  }
  // Encryption may have already expired and closed the session. Do not arm a late timer.
  if (alive()) timer = setInterval(() => {
    if (!alive()) return
    if (latest && !sendBusy) broadcast(latest)
  }, 500)
  const handle: MigrationHandle = {
    async confirm(payload) {
      if (!alive() || opts.role !== 'send' || !exchange || !binding || phase !== 'confirm' || approved) throw new Error('Invalid migration state')
      // Snapshot JSON before awaits. Never retain a plaintext payload for retransmission.
      let serialized: string
      try {
        serialized = JSON.stringify({ v: 1, transcript: binding, payload })
        if (!Object.hasOwn(JSON.parse(serialized), 'payload') || encoder.encode(serialized).length > MAX_PAYLOAD) throw new Error()
      } catch { throw new Error('Invalid migration payload') }
      approved = true
      sendBusy = true
      state('transferring')
      try {
        await Promise.resolve() // cancellation/state callback can revoke approval before encryption
        if (!alive()) return
        const ciphertext = nip44.encrypt(serialized, nip44.getConversationKey(identity.secretKey, exchange.receiver))
        const event = await encrypt({ v: 1, type: 'transfer', transcript: binding, ciphertext })
        if (!event || !alive()) return
        latest = event
        broadcast(event)
      } catch {
        if (alive()) { state('error'); stop() }
        throw new Error('Migration failed')
      } finally { sendBusy = false }
    },
    cancel: stop,
  }
  return handle
}
