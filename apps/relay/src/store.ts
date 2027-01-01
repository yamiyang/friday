import { isAddressableKind, isReplaceableKind } from '@friday/schema'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { Filter } from 'nostr-tools/filter'
import type { NostrEvent } from 'nostr-tools/pure'
import { tagValue } from './policy'

export type SaveResult = 'saved' | 'duplicate' | 'stale'

export interface EventStore {
  save(event: NostrEvent): Promise<SaveResult>
  /** Newest first; each filter is capped at min(filter.limit, maxLimit). */
  query(filters: Filter[], maxLimit: number): Promise<NostrEvent[]>
  close(): Promise<void>
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  pubkey TEXT NOT NULL,
  kind INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  rkey TEXT,
  raw TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_by_time ON events (created_at DESC);
CREATE INDEX IF NOT EXISTS events_by_author ON events (pubkey, kind, created_at DESC);
CREATE INDEX IF NOT EXISTS events_by_kind ON events (kind, created_at DESC);
CREATE INDEX IF NOT EXISTS events_by_rkey ON events (rkey);
CREATE TABLE IF NOT EXISTS tags (event_id TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS tags_by_value ON tags (name, value);
CREATE INDEX IF NOT EXISTS tags_by_event ON tags (event_id);
`

/** Key under which only the newest event survives (NIP-01 replaceable / addressable events). */
export function replaceKey(event: NostrEvent): string | null {
  if (isReplaceableKind(event.kind)) return `${event.kind}:${event.pubkey}`
  if (isAddressableKind(event.kind)) return `${event.kind}:${event.pubkey}:${tagValue(event, 'd') ?? ''}`
  return null
}

function buildQuery(filter: Filter & { fridayAfter?: string }, limit: number): { sql: string; params: SQLInputValue[] } | null {
  const where: string[] = []
  const params: SQLInputValue[] = []
  const inList = (column: string, values: (string | number)[]) => {
    where.push(`${column} IN (${values.map(() => '?').join(',')})`)
    params.push(...values)
  }
  const lists: [string, (string | number)[] | undefined][] = [
    ['id', filter.ids],
    ['pubkey', filter.authors],
    ['kind', filter.kinds],
  ]
  for (const [column, values] of lists) {
    if (values === undefined) continue
    if (values.length === 0) return null
    inList(column, values)
  }
  if (filter.since !== undefined) {
    where.push('created_at >= ?')
    params.push(filter.since)
  }
  if (filter.until !== undefined) {
    where.push('created_at <= ?')
    params.push(filter.until)
    if (filter.fridayAfter) {
      where.push('(created_at < ? OR id > ?)')
      params.push(filter.until, filter.fridayAfter)
    }
  }
  for (const [key, values] of Object.entries(filter)) {
    if (!key.startsWith('#')) continue
    const list = values as string[]
    if (list.length === 0) return null
    where.push(
      `EXISTS (SELECT 1 FROM tags t WHERE t.event_id = events.id AND t.name = ? AND t.value IN (${list.map(() => '?').join(',')}))`,
    )
    params.push(key.slice(1), ...list)
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  params.push(limit)
  return { sql: `SELECT raw FROM events ${clause} ORDER BY created_at DESC, id ASC LIMIT ?`, params }
}

export class SqliteEventStore implements EventStore {
  readonly db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec(SCHEMA)
  }

  async save(event: NostrEvent): Promise<SaveResult> {
    const rkey = replaceKey(event)
    this.db.exec('BEGIN')
    try {
      const result = this.#save(event, rkey)
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  #save(event: NostrEvent, rkey: string | null): SaveResult {
    if (this.db.prepare('SELECT 1 FROM events WHERE id = ?').get(event.id)) return 'duplicate'
    if (rkey) {
      const existing = this.db.prepare('SELECT id, created_at FROM events WHERE rkey = ?').get(rkey) as
        | { id: string; created_at: number }
        | undefined
      if (existing) {
        const newer = event.created_at > existing.created_at || (event.created_at === existing.created_at && event.id < existing.id)
        if (!newer) return 'stale'
        this.db.prepare('DELETE FROM tags WHERE event_id = ?').run(existing.id)
        this.db.prepare('DELETE FROM events WHERE id = ?').run(existing.id)
      }
    }
    this.db
      .prepare('INSERT INTO events (id, pubkey, kind, created_at, rkey, raw) VALUES (?, ?, ?, ?, ?, ?)')
      .run(event.id, event.pubkey, event.kind, event.created_at, rkey, JSON.stringify(event))
    const insertTag = this.db.prepare('INSERT INTO tags (event_id, name, value) VALUES (?, ?, ?)')
    for (const [name, value] of event.tags) {
      if (name?.length === 1 && value !== undefined) insertTag.run(event.id, name, value)
    }
    return 'saved'
  }

  async query(filters: Filter[], maxLimit: number): Promise<NostrEvent[]> {
    const byId = new Map<string, NostrEvent>()
    for (const filter of filters) {
      const query = buildQuery(filter, Math.min(filter.limit ?? maxLimit, maxLimit))
      if (!query) continue
      for (const row of this.db.prepare(query.sql).all(...query.params)) {
        const event = JSON.parse(row.raw as string) as NostrEvent
        byId.set(event.id, event)
      }
    }
    return [...byId.values()].sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1))
  }

  async close(): Promise<void> {
    this.db.close()
  }
}
