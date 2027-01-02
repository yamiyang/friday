import type { ChatMessage, ChatStore, Contact, ContactMutation, ContactTransactionOptions, ConversationRecord, ListMessagesOptions } from '@friday/core'
import { checkContactTransaction, DEFAULT_PAGE } from '@friday/core'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS contacts (pubkey TEXT PRIMARY KEY, added_at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  session_id TEXT,
  created_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages (conversation_id, created_at, id);
`
const SESSION_INDEX = `CREATE INDEX IF NOT EXISTS messages_by_session ON messages (conversation_id, session_id, created_at, id);`

type Row = Record<string, unknown>
const parse = <T>(row: Row | undefined): T | undefined => (row ? (JSON.parse(row.data as string) as T) : undefined)

/** ChatStore on Node's built-in SQLite (`node:sqlite`, Node ≥ 22.13). Use `:memory:` for tests. */
export class SqliteChatStore implements ChatStore {
  readonly db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
    this.db.exec(SCHEMA)
    const columns = this.db.prepare('PRAGMA table_info(messages)').all() as { name: string }[]
    if (!columns.some((column) => column.name === 'session_id'))
      this.db.exec('ALTER TABLE messages ADD COLUMN session_id TEXT')
    this.db.exec(SESSION_INDEX)
  }

  async getMeta(key: string) {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)
    return row?.value as string | undefined
  }

  async setMeta(key: string, value: string) {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  async transactMeta(key: string, update: (current: string | undefined) => string) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = update(this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value as string | undefined)
      this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
      this.db.exec('COMMIT')
      return value
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  async putContact(contact: Contact) {
    this.db
      .prepare(
        'INSERT INTO contacts (pubkey, added_at, data) VALUES (?, ?, ?) ON CONFLICT(pubkey) DO UPDATE SET added_at = excluded.added_at, data = excluded.data',
      )
      .run(contact.pubkey, contact.addedAt, JSON.stringify(contact))
  }

  async getContact(pubkey: string) {
    return parse<Contact>(this.db.prepare('SELECT data FROM contacts WHERE pubkey = ?').get(pubkey))
  }

  async updateContact(pubkey: string, update: (existing: Contact | undefined) => Contact) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const contact = update(parse<Contact>(this.db.prepare('SELECT data FROM contacts WHERE pubkey = ?').get(pubkey)))
      this.db.prepare('INSERT INTO contacts (pubkey, added_at, data) VALUES (?, ?, ?) ON CONFLICT(pubkey) DO UPDATE SET added_at = excluded.added_at, data = excluded.data')
        .run(contact.pubkey, contact.addedAt, JSON.stringify(contact))
      this.db.exec('COMMIT')
      return contact
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  async transactContact(pubkey: string, metaKey: string | undefined,
    update: (existing: Contact | undefined, meta: string | undefined) => ContactMutation | undefined,
    options: ContactTransactionOptions = {}) {
    checkContactTransaction(options)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = parse<Contact>(this.db.prepare('SELECT data FROM contacts WHERE pubkey = ?').get(pubkey))
      const meta = metaKey === undefined ? undefined : this.db.prepare('SELECT value FROM meta WHERE key = ?').get(metaKey)?.value as string | undefined
      const change = update(current, meta)
      if (change) {
        if (change.contact.pubkey !== pubkey) throw new Error('Contact key mismatch')
        this.db.prepare('INSERT INTO contacts (pubkey, added_at, data) VALUES (?, ?, ?) ON CONFLICT(pubkey) DO UPDATE SET added_at = excluded.added_at, data = excluded.data')
          .run(pubkey, change.contact.addedAt, JSON.stringify(change.contact))
        if (metaKey !== undefined && change.metaValue !== undefined) this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(metaKey, change.metaValue)
      }
      checkContactTransaction(options)
      this.db.exec('COMMIT')
      return change?.contact
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  async listContacts() {
    return this.db
      .prepare('SELECT data FROM contacts ORDER BY added_at, pubkey')
      .all()
      .map((row) => parse<Contact>(row) as Contact)
  }

  async removeContact(pubkey: string) {
    this.db.prepare('DELETE FROM contacts WHERE pubkey = ?').run(pubkey)
  }

  async putMessage(message: ChatMessage) {
    const result = this.db
      .prepare(
        'INSERT OR IGNORE INTO messages (id, conversation_id, session_id, created_at, data) VALUES (?, ?, ?, ?, ?)',
      )
      .run(message.id, message.conversationId, message.sessionId ?? null, message.createdAt, JSON.stringify(message))
    return result.changes > 0
  }

  async getMessage(id: string) {
    return parse<ChatMessage>(this.db.prepare('SELECT data FROM messages WHERE id = ?').get(id))
  }

  async listMessages(conversationId: string, opts: ListMessagesOptions = {}) {
    const limit = Math.max(0, opts.limit ?? DEFAULT_PAGE)
    const rows =
      opts.sessionId === undefined
        ? this.db
            .prepare(
              `SELECT data FROM messages WHERE conversation_id = ? AND created_at < ?
               ORDER BY created_at DESC, id DESC LIMIT ?`,
            )
            .all(conversationId, opts.before ?? Number.MAX_SAFE_INTEGER, limit)
        : this.db
            .prepare(
              `SELECT data FROM messages WHERE conversation_id = ? AND session_id = ? AND created_at < ?
               ORDER BY created_at DESC, id DESC LIMIT ?`,
            )
            .all(
              conversationId,
              opts.sessionId,
              opts.before ?? Number.MAX_SAFE_INTEGER,
              limit,
            )
    return rows.map((row) => parse<ChatMessage>(row) as ChatMessage).reverse()
  }

  async listConversations(): Promise<ConversationRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT data FROM (
           SELECT data, created_at, id,
             ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY created_at DESC, id DESC) AS rn
           FROM messages
         ) WHERE rn = 1 ORDER BY created_at DESC, id DESC`,
      )
      .all()
    return rows.map((row) => {
      const lastMessage = parse<ChatMessage>(row) as ChatMessage
      return { id: lastMessage.conversationId, participants: lastMessage.participants, lastMessage }
    })
  }

  async close() {
    this.db.close()
  }
}
