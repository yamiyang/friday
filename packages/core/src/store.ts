import { type ChatMessage, compareMessages } from './message'

export interface AgentInfo {
  /** e.g. `openclaw`, `hermes`, `mcp`. */
  platform: string
  /** Unix seconds. */
  pairedAt: number
}

export interface Contact {
  pubkey: string
  name?: string
  relays: string[]
  addedAt: number
  /** Public opaque lifetime ID; optional for legacy contacts. */
  incarnation?: string
  /** Explicit Agent authorization: pairing or user-confirmed capability recovery. */
  agent?: AgentInfo
}

export interface ListMessagesOptions {
  /** Max messages returned (the most recent ones). Default 50. */
  limit?: number
  /** Only messages strictly older than this unix-seconds timestamp. */
  before?: number
  /** Only messages belonging to this symmetric session id. */
  sessionId?: string
}

export interface ConversationRecord {
  id: string
  participants: string[]
  lastMessage: ChatMessage
}

/** Platform storage contract. Implementations: memory (here), SQLite (CLI), IndexedDB (PWA). */
export interface ChatStore {
  getMeta(key: string): Promise<string | undefined>
  setMeta(key: string, value: string): Promise<void>
  /** Atomic metadata read/modify/write; synchronous updater, throwing aborts the write. */
  transactMeta?(key: string, update: (current: string | undefined) => string): Promise<string>
  putContact(contact: Contact): Promise<void>
  /** Atomic read/merge/write. Updater must be synchronous; throwing aborts the write. */
  updateContact?(pubkey: string, update: (existing: Contact | undefined) => Contact): Promise<Contact>
  /** Strong atomic contact/metadata commit. Cancellation before commit rolls back;
   * after commit it has no effect. Updater must be synchronous. */
  transactContact?(pubkey: string, metaKey: string | undefined,
    update: (existing: Contact | undefined, meta: string | undefined) => ContactMutation | undefined,
    options?: ContactTransactionOptions): Promise<Contact | undefined>
  getContact(pubkey: string): Promise<Contact | undefined>
  /** Ordered by `addedAt` ascending. */
  listContacts(): Promise<Contact[]>
  removeContact(pubkey: string): Promise<void>
  /** Returns false when a message with the same id already exists. */
  putMessage(message: ChatMessage): Promise<boolean>
  getMessage(id: string): Promise<ChatMessage | undefined>
  /** Ascending by time. */
  listMessages(conversationId: string, opts?: ListMessagesOptions): Promise<ChatMessage[]>
  /** Most recently active first. */
  listConversations(): Promise<ConversationRecord[]>
  close(): Promise<void>
}

export const DEFAULT_PAGE = 50

export interface ContactMutation { contact: Contact; metaValue?: string }
export interface ContactTransactionOptions { signal?: AbortSignal; deadline?: number; check?: () => void }
export function checkContactTransaction(options: ContactTransactionOptions = {}): void {
  if (options.signal?.aborted) throw new Error('恢复已取消')
  if (options.deadline !== undefined && Date.now() >= options.deadline) throw new Error('能力验证超时')
  options.check?.()
}

export function pageMessages(sortedAsc: ChatMessage[], opts: ListMessagesOptions = {}): ChatMessage[] {
  const limit = opts.limit ?? DEFAULT_PAGE
  const before = opts.before
  const eligible = before === undefined ? sortedAsc : sortedAsc.filter((m) => m.createdAt < before)
  return limit <= 0 ? [] : eligible.slice(-limit)
}

export class MemoryChatStore implements ChatStore {
  readonly #meta = new Map<string, string>()
  readonly #contacts = new Map<string, Contact>()
  readonly #messages = new Map<string, ChatMessage>()

  async getMeta(key: string) {
    return this.#meta.get(key)
  }

  async setMeta(key: string, value: string) {
    this.#meta.set(key, value)
  }

  async transactMeta(key: string, update: (current: string | undefined) => string) {
    const value = update(this.#meta.get(key))
    this.#meta.set(key, value)
    return value
  }

  async putContact(contact: Contact) {
    this.#contacts.set(contact.pubkey, structuredClone(contact))
  }

  async updateContact(pubkey: string, update: (existing: Contact | undefined) => Contact) {
    const current = this.#contacts.get(pubkey)
    const contact = update(current && structuredClone(current))
    await this.putContact(contact)
    return structuredClone(contact)
  }

  async transactContact(pubkey: string, metaKey: string | undefined,
    update: (existing: Contact | undefined, meta: string | undefined) => ContactMutation | undefined,
    options: ContactTransactionOptions = {}) {
    checkContactTransaction(options)
    const current = this.#contacts.get(pubkey)
    const change = update(current && structuredClone(current), metaKey === undefined ? undefined : this.#meta.get(metaKey))
    if (!change) return undefined
    const contact = structuredClone(change.contact)
    if (contact.pubkey !== pubkey) throw new Error('Contact key mismatch')
    checkContactTransaction(options)
    // No await/fallible work between these two synchronous mutations.
    this.#contacts.set(pubkey, contact)
    if (metaKey !== undefined && change.metaValue !== undefined) this.#meta.set(metaKey, change.metaValue)
    return structuredClone(contact)
  }

  async getContact(pubkey: string) {
    const contact = this.#contacts.get(pubkey)
    return contact && structuredClone(contact)
  }

  async listContacts() {
    return [...this.#contacts.values()].sort((a, b) => a.addedAt - b.addedAt).map((c) => structuredClone(c))
  }

  async removeContact(pubkey: string) {
    this.#contacts.delete(pubkey)
  }

  async putMessage(message: ChatMessage) {
    if (this.#messages.has(message.id)) return false
    this.#messages.set(message.id, structuredClone(message))
    return true
  }

  async getMessage(id: string) {
    const message = this.#messages.get(id)
    return message && structuredClone(message)
  }

  async listMessages(conversationId: string, opts?: ListMessagesOptions) {
    const all = [...this.#messages.values()]
      .filter((m) => m.conversationId === conversationId)
      .filter((m) => opts?.sessionId === undefined || m.sessionId === opts.sessionId)
      .sort(compareMessages)
    return pageMessages(all, opts).map((m) => structuredClone(m))
  }

  async listConversations() {
    const latest = new Map<string, ChatMessage>()
    for (const message of this.#messages.values()) {
      const current = latest.get(message.conversationId)
      if (!current || compareMessages(message, current) > 0) latest.set(message.conversationId, message)
    }
    return [...latest.values()]
      .sort((a, b) => compareMessages(b, a))
      .map((m) => ({ id: m.conversationId, participants: [...m.participants], lastMessage: structuredClone(m) }))
  }

  async close() {}
}
