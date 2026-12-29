import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateSecretKey } from 'nostr-tools/pure'
import { describe, expect, it, vi } from 'vitest'
import { SqliteChatStore } from '../../store-sqlite/src/sqlite-store'
import { identityFromSecretKey } from '../src/identity'
import { EncryptedOutbox } from '../src/outbox'
import { MemoryChatStore } from '../src/store'
import { sealMessage } from '../src/wrap'

const owner = identityFromSecretKey(generateSecretKey())
const alice = identityFromSecretKey(generateSecretKey())
const bob = identityFromSecretKey(generateSecretKey())
const namespace = `friday:outbox:v1:${owner.pubkey}`
const ack = [{ relay: 'local-mock', ok: true, message: '' }]
const nack = [{ relay: 'local-mock', ok: false, message: 'offline' }]
function sealed(text = 'PRIVATE_MESSAGE_ONLY_INSIDE_CIPHERTEXT') {
  // Nostr's Symbol(verified) cache is not part of the signed JSON wire event.
  return structuredClone(sealMessage(owner, [alice.pubkey, bob.pubkey], { text }, { createdAt: 100 }))
}
function barrier() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}

describe('EncryptedOutbox', () => {
  it('persists a new send during a blocked ACK and retains it when the earlier ACK is saved', async () => {
    const store = new MemoryChatStore()
    const outbox = new EncryptedOutbox(store, owner.pubkey)
    const one = sealed('one'), two = sealed('two')
    await outbox.enqueue(one.message.id, one.wraps)
    const entered = barrier(), release = barrier()
    const flushing = outbox.flush(async () => { entered.resolve(); await release.promise; return ack })
    await entered.promise
    const enqueue = outbox.enqueue(two.message.id, two.wraps)
    try {
      // Explicit event-loop turn, not an ACK timeout: disk work must complete independently.
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(JSON.parse((await store.getMeta(namespace))!).sends.map((s: { id: string }) => s.id)).toEqual([one.message.id, two.message.id])
    } finally { release.resolve(); await Promise.all([flushing, enqueue]) }
    expect(JSON.parse((await store.getMeta(namespace))!).sends).toEqual([{ id: two.message.id, wraps: two.wraps }])
  })
  it('persists only exact encrypted events and isolates its own namespace', async () => {
    const store = new MemoryChatStore()
    await store.setMeta(`friday:outbox:v1:${alice.pubkey}`, 'other-account-corruption')
    await store.setMeta('friday:unrelated', 'untouched')
    const reads = vi.spyOn(store, 'getMeta')
    const writes = vi.spyOn(store, 'setMeta')
    const outbox = new EncryptedOutbox(store, owner.pubkey)
    const send = sealed()
    // The entire sealed message must NOT be accepted/persisted; pass only wraps.
    await outbox.enqueue(send.message.id, send.wraps)
    const meta = (await store.getMeta(namespace))!
    expect(meta).not.toContain('PRIVATE_MESSAGE_ONLY_INSIDE_CIPHERTEXT')
    expect(meta).not.toContain(owner.nsec)
    expect(meta).not.toContain('secretKey')
    expect(JSON.parse(meta)).toEqual({ version: 1, sends: [{ id: send.message.id, wraps: send.wraps }] })
    const publish = vi.fn(async () => ack)
    expect(await outbox.flush(publish)).toEqual({ attempted: 3, acknowledged: 3, pending: 0, delivered: [send.message.id] })
    expect(publish.mock.calls).toHaveLength(3)
    expect(writes.mock.calls.every(([key]) => key === namespace)).toBe(true)
    expect(reads.mock.calls.every(([key]) => key === namespace)).toBe(true)
    expect(await store.getMeta('friday:unrelated')).toBe('untouched')
    expect(await store.getMeta(`friday:outbox:v1:${alice.pubkey}`)).toBe('other-account-corruption')
  })

  it('reopens SQLite with exact pending events after process-like recreation', async () => {
    // Local disposable directory; no production database or network is touched.
    const path = join(mkdtempSync(join(tmpdir(), 'friday-outbox-test-')), 'chat.db')
    const send = sealed()
    const first = new SqliteChatStore(path)
    await new EncryptedOutbox(first, owner.pubkey).enqueue(send.message.id, send.wraps)
    await first.close()
    const second = new SqliteChatStore(path)
    try {
      const seen: unknown[] = []
      const result = await new EncryptedOutbox(second, owner.pubkey).flush(async (event) => { seen.push(event); return ack })
      expect(seen).toEqual(send.wraps.map((wrap) => wrap.event))
      expect(result.pending).toBe(0)
      expect(JSON.parse((await second.getMeta(namespace))!).sends).toEqual([])
    } finally { await second.close() }
  })

  it('requires an ACK for EACH wrap, retaining failed recipient wraps with exact retry identity', async () => {
    const store = new MemoryChatStore()
    const outbox = new EncryptedOutbox(store, owner.pubkey)
    const send = sealed()
    const extra = sealed('SECOND_WRAP_FOR_ALICE').wraps[0]!
    const wraps = [...send.wraps, extra]
    await outbox.enqueue(send.message.id, wraps)
    const failed = [wraps[1]!, extra]
    const result = await outbox.flush(async (event) => failed.some((w) => w.event.id === event.id) ? nack : [...nack, ...ack])
    expect(result).toEqual({ attempted: 4, acknowledged: 2, pending: 2, delivered: [] })
    expect(JSON.parse((await store.getMeta(namespace))!).sends[0].wraps).toEqual(failed)
    const retried: unknown[] = []
    expect(await outbox.flush(async (event) => { retried.push(event); return ack })).toEqual({ attempted: 2, acknowledged: 2, pending: 0, delivered: [send.message.id] })
    expect(retried).toEqual(failed.map((w) => w.event))
  })

  it('retains wraps for empty ACK lists, rejected publishes, and synchronous throws', async () => {
    const store = new MemoryChatStore()
    const outbox = new EncryptedOutbox(store, owner.pubkey)
    const send = sealed()
    await outbox.enqueue(send.message.id, send.wraps)
    let calls = 0
    expect(await outbox.flush(() => {
      if (++calls === 1) return Promise.resolve([])
      if (calls === 2) return Promise.reject(new Error('mock failure'))
      throw new Error('mock synchronous failure')
    })).toEqual({ attempted: 3, acknowledged: 0, pending: 3, delivered: [] })
    expect(JSON.parse((await store.getMeta(namespace))!).sends[0].wraps).toEqual(send.wraps)
  })

  it('serializes concurrent enqueue/flush without stale writes or duplicate flush delivery', async () => {
    const store = new MemoryChatStore()
    const outbox = new EncryptedOutbox(store, owner.pubkey)
    const one = sealed('one'), two = sealed('two'), three = sealed('three')
    await outbox.enqueue(one.message.id, one.wraps)
    const entered = barrier(), release = barrier()
    const seen: string[] = []
    const flushing = outbox.flush(async (event) => {
      seen.push(event.id)
      if (seen.length === 1) { entered.resolve(); await release.promise }
      return ack
    })
    await entered.promise
    const enqueues = [outbox.enqueue(two.message.id, two.wraps), outbox.enqueue(three.message.id, three.wraps)]
    const nextFlush = outbox.flush(async (event) => { seen.push(event.id); return nack })
    release.resolve()
    await Promise.all([flushing, ...enqueues, nextFlush])
    expect(seen).toEqual([...one.wraps, ...two.wraps, ...three.wraps].map((w) => w.event.id))
    expect(JSON.parse((await store.getMeta(namespace))!).sends.map((s: { id: string }) => s.id)).toEqual([two.message.id, three.message.id])
  })

  it('snapshots caller-owned wraps and never resurrects ACKed wraps on duplicate enqueue', async () => {
    const store = new MemoryChatStore()
    const outbox = new EncryptedOutbox(store, owner.pubkey)
    const send = sealed()
    const original = structuredClone(send.wraps)
    const enqueue = outbox.enqueue(send.message.id, send.wraps)
    send.wraps[0]!.event.content = 'caller mutation'
    await enqueue
    await outbox.flush(async (event) => event.id === original[0]!.event.id ? ack : nack)
    await outbox.enqueue(send.message.id, original)
    expect(JSON.parse((await store.getMeta(namespace))!).sends[0].wraps).toEqual(original.slice(1))
  })

  it.each([
    'not-json', '{}', '{"version":2,"sends":[]}', '{"version":1,"sends":[],"plaintext":"bad"}',
  ])('fails closed on malformed persisted record %s without publishing or overwriting', async (record) => {
    const store = new MemoryChatStore()
    await store.setMeta(namespace, record)
    const outbox = new EncryptedOutbox(store, owner.pubkey)
    const publish = vi.fn(async () => ack)
    await expect(outbox.flush(publish)).rejects.toThrow('Invalid encrypted outbox')
    const send = sealed()
    await expect(outbox.enqueue(send.message.id, send.wraps)).rejects.toThrow('Invalid encrypted outbox')
    expect(publish).not.toHaveBeenCalled()
    expect(await store.getMeta(namespace)).toBe(record)
  })

  it('rejects wrong kind, plaintext content, mismatched recipient, forged signatures and extra sensitive fields', async () => {
    const send = sealed()
    const wrap = send.wraps[0]!
    const invalid = [
      { ...wrap, event: { ...wrap.event, kind: 14 } },
      { ...wrap, event: { ...wrap.event, content: 'PRIVATE_SYSTEM_PROMPT' } },
      { ...wrap, recipient: bob.pubkey },
      { ...wrap, event: { ...wrap.event, sig: '0'.repeat(128) } },
      { ...wrap, event: { ...wrap.event, system: 'PRIVATE_SYSTEM_PROMPT' } },
      { ...wrap, secretKey: 'PRIVATE_KEY' },
    ]
    const store = new MemoryChatStore()
    const outbox = new EncryptedOutbox(store, owner.pubkey)
    for (const bad of invalid) await expect(outbox.enqueue(send.message.id, [bad])).rejects.toThrow('Invalid encrypted outbox')
    expect(await store.getMeta(namespace)).toBeUndefined()
    for (const bad of invalid) {
      const record = JSON.stringify({ version: 1, sends: [{ id: send.message.id, wraps: [bad] }] })
      await store.setMeta(namespace, record)
      const publish = vi.fn(async () => ack)
      await expect(outbox.flush(publish)).rejects.toThrow('Invalid encrypted outbox')
      expect(publish).not.toHaveBeenCalled()
      expect(await store.getMeta(namespace)).toBe(record)
    }
  })

  it('persists ACK progress before a later disk failure and retries the exact unsaved wrap', async () => {
    const store = new MemoryChatStore()
    const outbox = new EncryptedOutbox(store, owner.pubkey)
    const send = sealed()
    await outbox.enqueue(send.message.id, send.wraps)
    const save = store.setMeta.bind(store)
    vi.spyOn(store, 'setMeta')
      .mockImplementationOnce(save)
      .mockRejectedValueOnce(new Error('disk unavailable'))
    await expect(outbox.flush(async () => ack)).rejects.toThrow('disk unavailable')
    const remaining = send.wraps.slice(1)
    expect(JSON.parse((await store.getMeta(namespace))!).sends[0].wraps).toEqual(remaining)
    const retried: unknown[] = []
    await outbox.flush(async (event) => { retried.push(event); return ack })
    expect(retried).toEqual(remaining.map((wrap) => wrap.event))
  })

  it('validates every persisted send before publishing even one valid earlier event', async () => {
    const store = new MemoryChatStore()
    const one = sealed(), two = sealed('other')
    two.wraps[0]!.event.sig = '0'.repeat(128)
    const record = JSON.stringify({ version: 1, sends: [
      { id: one.message.id, wraps: one.wraps }, { id: two.message.id, wraps: two.wraps },
    ] })
    await store.setMeta(namespace, record)
    const publish = vi.fn(async () => ack)
    await expect(new EncryptedOutbox(store, owner.pubkey).flush(publish)).rejects.toThrow('Invalid encrypted outbox')
    expect(publish).not.toHaveBeenCalled()
    expect(await store.getMeta(namespace)).toBe(record)
  })

  it('rejects invalid identity namespaces, empty batches and duplicated signed events', async () => {
    const store = new MemoryChatStore()
    expect(() => new EncryptedOutbox(store, 'bad:namespace')).toThrow('Invalid encrypted outbox')
    const outbox = new EncryptedOutbox(store, owner.pubkey)
    const send = sealed()
    await expect(outbox.enqueue(send.message.id, [])).rejects.toThrow('Invalid encrypted outbox')
    await expect(outbox.enqueue(send.message.id, [send.wraps[0]!, send.wraps[0]!])).rejects.toThrow('Invalid encrypted outbox')
    await outbox.enqueue(send.message.id, send.wraps)
    await expect(outbox.enqueue('0'.repeat(64), send.wraps)).rejects.toThrow('Invalid encrypted outbox')
    expect(JSON.parse((await store.getMeta(namespace))!).sends).toHaveLength(1)
  })

  it('does not poison the serialization queue after a storage write failure', async () => {
    const store = new MemoryChatStore()
    const outbox = new EncryptedOutbox(store, owner.pubkey)
    const send = sealed()
    vi.spyOn(store, 'setMeta').mockRejectedValueOnce(new Error('disk full'))
    await expect(outbox.enqueue(send.message.id, send.wraps)).rejects.toThrow('disk full')
    await outbox.enqueue(send.message.id, send.wraps)
    expect((await outbox.flush(async () => ack)).pending).toBe(0)
  })
})

it('rejects invalid persisted record types and truncated transport payloads before publishing', async () => {
  const store = new MemoryChatStore()
  const outbox = new EncryptedOutbox(store, owner.pubkey)
  const publish = vi.fn(async () => ack)
  const send = sealed()
  send.wraps[0]!.event.content = 'AgAA'
  for (const record of [null, [], { version: 1, sends: [{ id: send.message.id, wraps: send.wraps }] }]) {
    await store.setMeta(namespace, JSON.stringify(record))
    await expect(outbox.flush(publish)).rejects.toThrow('Invalid encrypted outbox')
  }
  expect(publish).not.toHaveBeenCalled()
})
