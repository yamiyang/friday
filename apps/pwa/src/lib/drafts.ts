import { decryptLocalData, encryptLocalData, type Identity } from '@friday/core'
type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export interface Draft { text: string; version: string | null }

// Same-page remounts need notification too: native storage events only reach other pages.
const clears = new WeakMap<KeyValueStorage, Map<string, Set<(version: string | null) => void>>>()

/** One record per full account public key + conversation, no shared whole-map writes. */
export class LocalDraft {
  readonly key: string
  readonly storage: KeyValueStorage
  readonly identity: Identity
  readonly conversationId: string
  constructor(storage: KeyValueStorage, identity: Identity, conversationId: string) {
    this.storage = storage
    this.identity = identity
    this.conversationId = conversationId
    this.key = `friday.draft.v1:${identity.pubkey}:${encodeURIComponent(conversationId)}`
  }

  read(): Draft {
    const version = this.storage.getItem(this.key)
    if (!version) return { text: '', version: null }
    const record = JSON.parse(version)
    if (record.v !== 1 || !Array.isArray(record.chunks) || !record.chunks.every((c: unknown) => typeof c === 'string')) {
      throw new Error('Invalid local draft')
    }
    const data = JSON.parse(decryptLocalData(this.identity, record.chunks))
    if (data.pubkey !== this.identity.pubkey || data.conversationId !== this.conversationId || typeof data.text !== 'string') {
      throw new Error('Invalid local draft context')
    }
    return { text: data.text, version }
  }

  write(text: string): Draft {
    if (!text) {
      this.storage.removeItem(this.key)
      return { text, version: null }
    }
    const chunks = encryptLocalData(this.identity, JSON.stringify({ pubkey: this.identity.pubkey, conversationId: this.conversationId, text }))
    const version = JSON.stringify({ v: 1, chunks })
    this.storage.setItem(this.key, version)
    return { text, version }
  }

  onClear(listener: (version: string | null) => void): () => void {
    let records = clears.get(this.storage)
    if (!records) clears.set(this.storage, records = new Map())
    let listeners = records.get(this.key)
    if (!listeners) records.set(this.key, listeners = new Set())
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) records.delete(this.key)
    }
  }

  /** A newer edit (even edited then reverted) is a different randomized ciphertext revision. */
  clearSent(version: string | null): boolean {
    if (this.storage.getItem(this.key) !== version) return false
    this.storage.removeItem(this.key)
    for (const listener of clears.get(this.storage)?.get(this.key) ?? []) listener(version)
    return true
  }
}
