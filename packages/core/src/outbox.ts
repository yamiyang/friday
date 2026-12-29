import { KIND_GIFT_WRAP } from '@friday/schema'
import { type NostrEvent, verifyEvent } from 'nostr-tools/pure'
import { HEX64 } from './identity'
import type { PublishResult } from './relay-client'
import type { ChatStore } from './store'
import { MAX_WRAP_CONTENT } from './wrap'

export interface OutboxWrap {
  recipient: string
  event: NostrEvent
}

export interface OutboxFlushResult {
  /** Counts wraps, not recipients, messages or relays. */
  attempted: number
  acknowledged: number
  pending: number
  /** Send IDs whose final pending wrap was acknowledged during this flush. */
  delivered: string[]
}

export type OutboxPublisher = (event: NostrEvent) => Promise<readonly PublishResult[]>
interface OutboxSend { id: string; wraps: OutboxWrap[] }
interface OutboxRecord { version: 1; sends: OutboxSend[] }

function invalid(): never { throw new Error('Invalid encrypted outbox') }
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid()
  const record = value as Record<string, unknown>
  if (Object.keys(record).length !== keys.length || keys.some((key) => !Object.hasOwn(record, key))) return invalid()
  return record
}
function pubkey(value: unknown): value is string { return typeof value === 'string' && HEX64.test(value) }

/** Strict wire allowlist: unknown fields cannot silently persist plaintext or key material. */
function validateWrap(value: unknown): OutboxWrap {
  const wrap = object(value, ['recipient', 'event'])
  const event = object(wrap.event, ['id', 'pubkey', 'created_at', 'kind', 'tags', 'content', 'sig'])
  if (!pubkey(wrap.recipient) || !pubkey(event.id) || !pubkey(event.pubkey)
    || event.kind !== KIND_GIFT_WRAP || !Number.isSafeInteger(event.created_at) || (event.created_at as number) < 0
    || typeof event.sig !== 'string' || !/^[0-9a-f]{128}$/.test(event.sig)
    || typeof event.content !== 'string' || event.content.length > MAX_WRAP_CONTENT
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(event.content) || event.content.length % 4 !== 0
    || !Array.isArray(event.tags) || event.tags.length !== 1
    || !Array.isArray(event.tags[0]) || event.tags[0].length !== 2
    || event.tags[0][0] !== 'p' || event.tags[0][1] !== wrap.recipient) return invalid()
  // NIP-44 v2 payload: version + nonce + padded ciphertext + MAC, 99..65603 bytes.
  // No decryption or identity secret is needed (or accepted) by this helper.
  const payload = atob(event.content)
  if (payload.charCodeAt(0) !== 2 || payload.length < 99 || payload.length > 65603) return invalid()
  const signed = event as unknown as NostrEvent
  if (!verifyEvent(signed)) return invalid()
  return { recipient: wrap.recipient, event: signed }
}

function validateRecord(value: unknown): OutboxRecord {
  const record = object(value, ['version', 'sends'])
  if (record.version !== 1 || !Array.isArray(record.sends)) return invalid()
  const ids = new Set<string>()
  const eventIds = new Set<string>()
  const sends = record.sends.map((value) => {
    const send = object(value, ['id', 'wraps'])
    if (!pubkey(send.id) || ids.has(send.id) || !Array.isArray(send.wraps) || send.wraps.length === 0) return invalid()
    ids.add(send.id)
    const wraps = send.wraps.map((value) => {
      const wrap = validateWrap(value)
      if (eventIds.has(wrap.event.id)) return invalid()
      eventIds.add(wrap.event.id)
      return wrap
    })
    return { id: send.id, wraps }
  })
  return { version: 1, sends }
}

/**
 * Durable encrypted transport queue. Enqueue ONLY already sealed/signed NIP-59 wraps,
 * never SealedMessage, ChatMessage, plaintext, system settings or identity secrets.
 * Caller must exclude ephemeral activity/capability controls before sealing/enqueuing:
 * their encrypted content is deliberately opaque to this helper.
 *
 * Operations are serialized per instance (not cross-tab/process atomicity). Await
 * enqueue before the first publish; call flush on startup/reconnect. Storage errors
 * reject without clearing data. A crash after relay ACK but before save may replay
 * the SAME signed event, which is safe under Nostr event-ID deduplication.
 */
export class EncryptedOutbox {
  readonly #store: Pick<ChatStore, 'getMeta' | 'setMeta'>
  readonly #key: string
  #tail: Promise<void> = Promise.resolve()
  #flushTail: Promise<void> = Promise.resolve()

  constructor(store: Pick<ChatStore, 'getMeta' | 'setMeta'>, identityPubkey: string) {
    if (!pubkey(identityPubkey)) invalid()
    this.#store = store
    this.#key = `friday:outbox:v1:${identityPubkey}`
  }

  /** Immutable batch keyed by rumor/message ID; an already pending ID is a no-op. */
  enqueue(sendId: string, wraps: readonly OutboxWrap[]): Promise<void> {
    // Snapshot synchronously, before caller mutation or waiting on an active flush.
    let send: OutboxSend
    try {
      send = validateRecord({ version: 1, sends: [{ id: sendId, wraps: structuredClone(wraps) }] }).sends[0]!
    } catch { return Promise.reject(new Error('Invalid encrypted outbox')) }
    return this.#serialize(async () => {
      const record = await this.#read()
      if (record.sends.some((pending) => pending.id === send.id)) return
      record.sends.push(send)
      // Also reject event-ID reuse across send IDs.
      validateRecord(record)
      await this.#save(record)
    })
  }

  /** Failure/empty ACK retains that wrap; at least one strict `ok: true` ACK removes it. */
  flush(publish: OutboxPublisher): Promise<OutboxFlushResult> {
    // Serialize publishers, but never hold the disk lock while waiting for network ACKs.
    const work = this.#flushTail.then(async () => {
      const record = await this.#serialize(() => this.#read())
      const result: OutboxFlushResult = { attempted: 0, acknowledged: 0, pending: 0, delivered: [] }
      // Read and validate the ENTIRE record before any publication (fail closed).
      for (const send of [...record.sends]) {
        for (const wrap of [...send.wraps]) {
          result.attempted++
          let acknowledged = false
          try {
            const acks = await publish(structuredClone(wrap.event))
            acknowledged = Array.isArray(acks) && acks.some((ack) => ack?.ok === true)
          } catch { /* Transport failures remain pending; do not persist error text. */ }
          if (!acknowledged) continue
          // Re-read under the disk lock: concurrent enqueue must survive this ACK save.
          await this.#serialize(async () => {
            const latest = await this.#read()
            const pendingSend = latest.sends.find(pending => pending.id === send.id)!
            pendingSend.wraps = pendingSend.wraps.filter(pending => pending.event.id !== wrap.event.id)
            if (pendingSend.wraps.length === 0) latest.sends = latest.sends.filter(pending => pending.id !== send.id)
            await this.#save(latest)
            if (pendingSend.wraps.length === 0) result.delivered.push(send.id)
          })
          result.acknowledged++
        }
      }
      result.pending = await this.#serialize(async () => (await this.#read()).sends.reduce((count, send) => count + send.wraps.length, 0))
      return result
    })
    this.#flushTail = work.then(() => undefined, () => undefined)
    return work
  }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(operation)
    this.#tail = result.then(() => undefined, () => undefined)
    return result
  }

  async #read(): Promise<OutboxRecord> {
    const raw = await this.#store.getMeta(this.#key)
    if (raw === undefined) return { version: 1, sends: [] }
    try { return validateRecord(JSON.parse(raw)) } catch { return invalid() }
  }

  #save(record: OutboxRecord): Promise<void> {
    return this.#store.setMeta(this.#key, JSON.stringify(record))
  }
}
