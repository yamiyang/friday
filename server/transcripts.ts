import { atomic } from './atomic'
import type { DatabaseSync } from 'node:sqlite'
// The conversation index contains encrypted user snippets. A monotonically increasing
// message ID gives stable ordering even when multiple requests share a timestamp.
export const transcriptSchema = `
CREATE TABLE IF NOT EXISTS conversations (
  owner TEXT NOT NULL, agent TEXT NOT NULL, session TEXT NOT NULL,
  title BLOB NOT NULL, preview BLOB NOT NULL, updated INTEGER NOT NULL, latest INTEGER NOT NULL,
  PRIMARY KEY(owner, agent, session),
  FOREIGN KEY(owner, agent) REFERENCES agents(owner, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS conversations_by_latest ON conversations(owner,agent,latest DESC);

CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL, agent TEXT NOT NULL, session TEXT NOT NULL,
  created INTEGER NOT NULL, body BLOB NOT NULL,
  FOREIGN KEY(owner,agent,session) REFERENCES conversations(owner,agent,session) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages(owner,agent,session,seq DESC);

CREATE TABLE IF NOT EXISTS tool_calls (
  seq INTEGER NOT NULL REFERENCES messages(seq) ON DELETE CASCADE,
  position INTEGER NOT NULL, body BLOB NOT NULL,
  PRIMARY KEY(seq,position)
);

`

export type Codec = {
  seal(label: string, value: unknown): Uint8Array
  open<T>(label: string, data: Uint8Array): T
}
type Text = { type: 'text' | 'system'; text: string }
type Tool = {
  type: 'tool'
  id: string
  name: string
  title?: string
  args: Record<string, string>
  status: 'done'
  result: string
  failed?: true
}
type Turn = {
  createdAt: number
  message: string
  thinking: false
  parts: (Text | Tool)[]
  usage?: { steps: number; used: number }
  error?: string
  /** The sender's explanation of the error. */
  errorText?: string
  retry?: true
}
type Stored = Omit<Turn, 'createdAt' | 'thinking' | 'parts'> & { parts: Text[] }
type Event = Record<string, unknown>
type Header = { session: string; title: string; preview: string; updatedAt: number }
type Page<T> = { before?: number } & T
type Writer = {
  event(event: Event): void
  finish(event: Event, answer?: string): void
}

const pageSize = 20
const pageBytes = 2 * 1024 * 1024
const checkpoint = 16384

// Count escaped UTF-16 units for the sidebar preview. Never bisect an emoji.
function fit(value: string, budget: number) {
  let offset = 0
  for (const character of value) {
    budget -= JSON.stringify(character).length - 2
    if (budget < 1) return value.slice(0, offset) + '…'
    offset += character.length
  }
  return value
}

export function transcripts(db: DatabaseSync, owner: string, agent: string, codec: Codec) {
  const label = (session: string, field: string) =>
    JSON.stringify(['transcript', owner, agent, session, field])
  const where = 'owner=? AND agent=? AND session=?'

  function begin(session: string, message: string): Writer {
    const ids = [owner, agent, session]
    const now = Math.floor(Date.now() / 1000)
    const title = fit(message.trim(), 121)

    const body: Stored = { message, parts: [], error: 'INTERRUPTED' }
    const seq = atomic(db, () => {
      db.prepare(
        `INSERT INTO conversations(owner,agent,session,title,preview,updated,latest)
      VALUES(?,?,?,?,?,?,0) ON CONFLICT(owner,agent,session) DO UPDATE SET
      preview=excluded.preview, updated=excluded.updated`,
      ).run(
        ...ids,
        codec.seal(label(session, 'title'), title),
        codec.seal(label(session, 'preview'), title),
        now,
      )
      const seq = Number(
        db
          .prepare(
            `INSERT INTO messages(owner,agent,session,created,body)
      VALUES(?,?,?,?,zeroblob(0))`,
          )
          .run(...ids, now).lastInsertRowid,
      )
      db.prepare('UPDATE messages SET body=? WHERE seq=?').run(
        codec.seal(label(session, 'turn:' + seq), body),
        seq,
      )
      db.prepare('UPDATE conversations SET latest=? WHERE ' + where).run(seq, ...ids)
      return seq
    })
    const commands = new Map<string, Pick<Tool, 'name' | 'title' | 'args'>>()
    let chars = 0,
      tools = 0
    let open: Text['type'] | undefined
    let closed = false

    // Message rows are immutable after completion. Never let a late stream
    // recreate a deleted session or overwrite the transcript after a newer request.
    function persist() {
      const result = db
        .prepare(
          `UPDATE messages SET body=? WHERE seq=? AND seq=(
        SELECT latest FROM conversations WHERE ${where})`,
        )
        .run(codec.seal(label(session, 'turn:' + seq), body), seq, ...ids)
      if (result.changes !== 1) throw Error('STALE_TURN')
      chars = 0
    }
    function event(e: Event) {
      if (closed) throw Error('STALE_TURN')
      if (e.type === 'text' || e.type === 'system') {
        const value = e.text as string
        if (open === e.type) body.parts.at(-1)!.text += value
        else body.parts.push({ type: e.type, text: value })
        open = e.type
        chars += value.length
        if (chars >= checkpoint) persist()
      }
      if (e.type === 'tool') {
        body.error = 'INTERRUPTED_TOOL'
        commands.set(e.id as string, {
          name: e.name as string,
          ...(typeof e.title === 'string' && { title: e.title }),
          args: e.args as Record<string, string>,
        })
        persist()
      }
      if (e.type === 'result') {
        const id = e.id as string
        const call = commands.get(id)
        if (!call || call.name !== e.name) throw Error('INVALID_RESULT')
        const result: Tool = {
          type: 'tool',
          id,
          ...call,
          status: 'done',
          result: e.result as string,
          ...(e.failed === true && { failed: true as const }),
        }
        const position = body.parts.length + tools
        atomic(db, () => {
          persist()
          db.prepare('INSERT INTO tool_calls(seq,position,body) VALUES(?,?,?)').run(
            seq,
            position,
            codec.seal(label(session, 'result:' + seq + ':' + position), result),
          )
        })
        commands.delete(id)
        tools++
        open = undefined
      }
    }
    function finish(e: Event, answer?: string) {
      if (closed) throw Error('STALE_TURN')
      closed = true
      atomic(db, () => {
        const delivered = e.type === 'done' && answer?.trim()
        if (delivered && answer) {
          if (open !== 'text') body.parts.push({ type: 'text', text: answer })
          delete body.error
          body.usage = { steps: e.steps as number, used: e.used as number }
          persist()
        } else {
          if (
            e.type === 'error' &&
            e.code !== 'DISCONNECTED' &&
            !(e.code === 'TIMEOUT' && body.error === 'INTERRUPTED_TOOL')
          ) {
            body.error = e.code as string
            if (typeof e.text === 'string') body.errorText = e.text
            if (e.retry === true) body.retry = true
          }
          persist()
        }
      })
    }
    return { event, finish }
  }
  function headers(count: number, before: number) {
    return db
      .prepare(
        `SELECT session,preview,title,updated,latest FROM conversations
    WHERE owner=? AND agent=? AND latest<? ORDER BY latest DESC LIMIT ?`,
      )
      .all(owner, agent, before, count)
  }
  function latest() {
    const row = headers(1, Number.MAX_SAFE_INTEGER)[0]
    if (!row) return
    const session = row.session as string
    return {
      session,
      preview: codec.open<string>(label(session, 'preview'), row.preview as Uint8Array),
      updatedAt: row.updated as number,
    }
  }
  function list(before = Number.MAX_SAFE_INTEGER): Page<{ items: Header[] }> {
    const rows = headers(pageSize + 1, before)
    const items = rows.slice(0, pageSize).map((row) => {
      const session = row.session as string
      return {
        session,
        title: codec.open<string>(label(session, 'title'), row.title as Uint8Array),
        preview: codec.open<string>(label(session, 'preview'), row.preview as Uint8Array),
        updatedAt: row.updated as number,
      }
    })
    return {
      items,
      ...(rows.length > pageSize && { before: rows[pageSize - 1]!.latest as number }),
    }
  }

  function read(
    session: string,
    before = Number.MAX_SAFE_INTEGER,
  ): Page<{ turns: Turn[] }> | undefined {
    const ids = [owner, agent, session]
    if (!db.prepare('SELECT 1 FROM conversations WHERE ' + where).get(...ids)) return
    const rows = db
      .prepare(
        `SELECT seq,length(body)+
    coalesce((SELECT sum(length(body)) FROM tool_calls WHERE seq=messages.seq),0) as bytes
    FROM messages WHERE ${where} AND seq<? ORDER BY seq DESC LIMIT ?`,
      )
      .all(...ids, before, pageSize + 1)
    const turns: Turn[] = []
    let bytes = 0
    for (const row of rows) {
      bytes += row.bytes as number
      if (turns.length >= pageSize || (turns.length > 0 && bytes > pageBytes))
        return { turns, before: rows[turns.length - 1]!.seq as number }
      const seq = row.seq as number
      const item = db.prepare('SELECT body,created FROM messages WHERE seq=?').get(seq)!
      const stored = codec.open<Stored>(label(session, 'turn:' + seq), item.body as Uint8Array)
      const parts: Turn['parts'] = stored.parts
      for (const call of db
        .prepare('SELECT position,body FROM tool_calls WHERE seq=? ORDER BY position')
        .all(seq)) {
        const position = call.position as number
        parts.splice(
          position,
          0,
          codec.open<Tool>(
            label(session, 'result:' + seq + ':' + position),
            call.body as Uint8Array,
          ),
        )
      }
      turns.unshift({ ...stored, createdAt: item.created as number, thinking: false, parts })
    }
    return { turns }
  }
  function remove(session: string) {
    return (
      db.prepare('DELETE FROM conversations WHERE ' + where).run(owner, agent, session).changes ===
      1
    )
  }
  return { begin, latest, list, read, remove }
}
