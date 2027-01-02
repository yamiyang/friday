import type { ChatMessage, ChatStore, Contact, ContactMutation, ContactTransactionOptions, ConversationRecord, ListMessagesOptions } from '@friday/core'
import { checkContactTransaction, compareMessages, DEFAULT_PAGE } from '@friday/core'
import Dexie from 'dexie'

interface MetaRow {
  key: string
  value: string
}

interface ConversationRow {
  id: string
  lastMessage: ChatMessage
}

/** ChatStore on IndexedDB (PWA). Each identity should use its own database name. */
export class IdbChatStore implements ChatStore {
  readonly db: Dexie

  constructor(name: string) {
    this.db = new Dexie(name)
    this.db.version(1).stores({
      meta: 'key',
      contacts: 'pubkey, addedAt',
      messages: 'id, [conversationId+createdAt+id]',
      conversations: 'id',
    })
    this.db.version(2).stores({
      meta: 'key',
      contacts: 'pubkey, addedAt',
      messages: 'id, sessionId, [conversationId+sessionId+createdAt+id], [conversationId+createdAt+id]',
      conversations: 'id',
    })
  }

  get #meta() {
    return this.db.table<MetaRow, string>('meta')
  }
  get #contacts() {
    return this.db.table<Contact, string>('contacts')
  }
  get #messages() {
    return this.db.table<ChatMessage, string>('messages')
  }
  get #conversations() {
    return this.db.table<ConversationRow, string>('conversations')
  }

  async getMeta(key: string) {
    return (await this.#meta.get(key))?.value
  }

  async setMeta(key: string, value: string) {
    await this.#meta.put({ key, value })
  }

  transactMeta(key: string, update: (current: string | undefined) => string) {
    return this.db.transaction('rw', this.#meta, async () => {
      const value = update((await this.#meta.get(key))?.value)
      await this.#meta.put({ key, value })
      return value
    })
  }

  async putContact(contact: Contact) {
    await this.#contacts.put(contact)
  }

  updateContact(pubkey: string, update: (existing: Contact | undefined) => Contact) {
    return this.db.transaction('rw', this.#contacts, async () => {
      const contact = update(await this.#contacts.get(pubkey))
      await this.#contacts.put(contact)
      return contact
    })
  }

  async transactContact(pubkey: string, metaKey: string | undefined,
    update: (existing: Contact | undefined, meta: string | undefined) => ContactMutation | undefined,
    options: ContactTransactionOptions = {}) {
    checkContactTransaction(options)
    let cleanup = () => {}
    try {
      return await this.db.transaction('rw', this.#contacts, this.#meta, async transaction => {
        const abort = () => { try { transaction.abort() } catch { /* Committed: cancellation is too late. */ } }
        const timer = options.deadline === undefined ? undefined : setTimeout(abort, Math.max(0, options.deadline - Date.now()))
        options.signal?.addEventListener('abort', abort, { once: true })
        cleanup = () => { if (timer !== undefined) clearTimeout(timer); options.signal?.removeEventListener('abort', abort) }
        // Keep cancellation wired until native complete, not just updater/put completion.
        transaction.idbtrans.addEventListener('complete', cleanup, { once: true })
        checkContactTransaction(options)
        const current = await this.#contacts.get(pubkey)
        const meta = metaKey === undefined ? undefined : (await this.#meta.get(metaKey))?.value
        checkContactTransaction(options)
        const change = update(current, meta)
        if (!change) return undefined
        if (change.contact.pubkey !== pubkey) throw new Error('Contact key mismatch')
        checkContactTransaction(options)
        await this.#contacts.put(change.contact)
        if (metaKey !== undefined && change.metaValue !== undefined) await this.#meta.put({ key: metaKey, value: change.metaValue })
        checkContactTransaction(options)
        return change.contact
      })
    } finally { cleanup() }
  }

  getContact(pubkey: string) {
    return this.#contacts.get(pubkey)
  }

  listContacts() {
    return this.#contacts.orderBy('addedAt').toArray()
  }

  async removeContact(pubkey: string) {
    await this.#contacts.delete(pubkey)
  }

  putMessage(message: ChatMessage) {
    return this.db.transaction('rw', this.#messages, this.#conversations, async () => {
      if (await this.#messages.get(message.id)) return false
      await this.#messages.add(message)
      const conversation = await this.#conversations.get(message.conversationId)
      if (!conversation || compareMessages(message, conversation.lastMessage) > 0) {
        await this.#conversations.put({ id: message.conversationId, lastMessage: message })
      }
      return true
    })
  }

  getMessage(id: string) {
    return this.#messages.get(id)
  }

  async listMessages(conversationId: string, opts: ListMessagesOptions = {}) {
    const limit = Math.min(opts.limit ?? DEFAULT_PAGE, 0xffffffff)
    if (limit <= 0) return []
    // Compound key bounds: '' sorts before every id, '\uffff' after every hex id.
    const upper = [opts.before ?? Number.POSITIVE_INFINITY, opts.before === undefined ? '\uffff' : '']
    if (opts.sessionId !== undefined) {
      const rows = await this.#messages
        .where('[conversationId+sessionId+createdAt+id]')
        .between(
          [conversationId, opts.sessionId, Number.NEGATIVE_INFINITY, ''],
          [conversationId, opts.sessionId, ...upper],
          true,
          false,
        )
        .reverse()
        .limit(limit)
        .toArray()
      return rows.reverse()
    }
    const rows = await this.#messages
      .where('[conversationId+createdAt+id]')
      .between([conversationId, Number.NEGATIVE_INFINITY, ''], [conversationId, ...upper], true, false)
      .reverse()
      .limit(limit)
      .toArray()
    return rows.reverse()
  }

  async listConversations(): Promise<ConversationRecord[]> {
    const rows = await this.#conversations.toArray()
    return rows
      .sort((a, b) => compareMessages(b.lastMessage, a.lastMessage))
      .map(({ id, lastMessage }) => ({ id, participants: lastMessage.participants, lastMessage }))
  }

  async close() {
    this.db.close()
  }
}
