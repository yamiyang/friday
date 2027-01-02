import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ChatMessage, Part, TurnIds } from '../../packages/schema/src/message'
import { atomic } from '../atomic'
import type { Codec } from '../codec'

export const transcriptSchema = `
CREATE TABLE IF NOT EXISTS chat_sessions (
  owner TEXT NOT NULL, agent TEXT NOT NULL, session TEXT NOT NULL,
  title BLOB NOT NULL, preview BLOB NOT NULL, updated INTEGER NOT NULL, latest INTEGER NOT NULL,
  PRIMARY KEY(owner,agent,session),
  FOREIGN KEY(owner,agent) REFERENCES agents(owner,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS chat_latest ON chat_sessions(owner,agent,latest DESC);
CREATE TABLE IF NOT EXISTS chat_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
  owner TEXT NOT NULL, agent TEXT NOT NULL, session TEXT NOT NULL,
  turn TEXT NOT NULL, body BLOB NOT NULL,
  FOREIGN KEY(owner,agent,session) REFERENCES chat_sessions(owner,agent,session) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS chat_page ON chat_messages(owner,agent,session,seq DESC);
CREATE INDEX IF NOT EXISTS chat_turn ON chat_messages(owner,agent,session,turn);
`

function preview(text: string) {
  let left = 121,
    value = ''
  for (const char of text.trim()) {
    left -= JSON.stringify(char).length - 2
    if (left < 1) return value + '…'
    value += char
  }
  return value
}
const where = 'owner=? AND agent=? AND session=?'
const limit = 20
export type TranscriptHooks = {
  claim?(session: string, messageId: string, parts: readonly Part[]): void
  remove?(session: string): void
}
export function transcripts(
  db: DatabaseSync,
  owner: string,
  agent: string,
  codec: Codec,
  hooks: TranscriptHooks = {},
) {
  const label = (session: string, field: string) =>
    JSON.stringify(['chat', owner, agent, session, field])
  function begin(
    session: string,
    content: string,
    ids: TurnIds = {
      userId: randomUUID(),
      messageId: randomUUID(),
      turnId: randomUUID(),
      createdAt: Math.floor(Date.now() / 1000),
    },
    parts?: readonly Part[],
  ) {
    const { createdAt, turnId, userId, messageId } = ids
    const base = { sessionId: session, turnId, createdAt }
    const scope = [owner, agent, session]
    const seal = (message: ChatMessage) => codec.seal(label(session, message.id), message)
    // A crash leaves an inert interruption, never an indefinitely active reply or a draft.
    const placeholder: ChatMessage = {
      ...base,
      id: messageId,
      senderId: agent,
      status: 'failed',
      content: '',
      error: 'INTERRUPTED',
    }
    const seq = atomic(db, () => {
      // Rebind the last placeholder by its original IDs after a host restart.
      const saved = db
        .prepare('SELECT seq FROM chat_messages WHERE ' + where + ' AND id=? AND turn=?')
        .get(...scope, messageId, turnId)
      if (saved) return Number(saved.seq)
      const snippet = preview(content)
      db.prepare(
        `INSERT INTO chat_sessions VALUES(?,?,?,?,?,?,0) ON CONFLICT(owner,agent,session)
        DO UPDATE SET preview=excluded.preview,updated=excluded.updated`,
      ).run(
        ...scope,
        codec.seal(label(session, 'title'), snippet),
        codec.seal(label(session, 'preview'), snippet),
        createdAt,
      )
      const insert = db.prepare(
        'INSERT INTO chat_messages(id,owner,agent,session,turn,body) VALUES(?,?,?,?,?,?)',
      )
      insert.run(
        userId,
        ...scope,
        turnId,
        seal({
          ...base,
          id: userId,
          senderId: 'self',
          status: 'completed',
          content,
          ...(parts?.length && { parts: [...parts] }),
        }),
      )
      if (parts?.length) hooks.claim?.(session, userId, parts)
      const result = insert.run(messageId, ...scope, turnId, seal(placeholder))
      db.prepare('UPDATE chat_sessions SET latest=? WHERE ' + where).run(
        result.lastInsertRowid,
        ...scope,
      )
      return result.lastInsertRowid
    })
    let closed = false
    return {
      finish(event: Record<string, unknown>, answer?: string) {
        if (closed) throw Error('STALE_TURN')
        closed = true
        const message = { ...placeholder }
        if (event.type === 'done' && answer?.trim()) {
          message.content = answer
          message.status = 'completed'
          delete message.error
        } else if (event.type === 'error' && event.code !== 'DISCONNECTED') {
          message.error = String(event.code)
          if (event.code === 'STOP') message.status = 'stopped'
          if (typeof event.text === 'string') message.errorText = event.text
          if (event.retry === true) message.retry = true
          if (typeof event.resume === 'string') message.resume = event.resume
        }
        atomic(db, () => {
          const written = db
            .prepare(
              `UPDATE chat_messages SET body=? WHERE seq=? AND seq=(SELECT latest FROM chat_sessions WHERE ${where})`,
            )
            .run(seal(message), seq, ...scope)
          if (!written.changes) throw Error('STALE_TURN')
          if (message.content)
            db.prepare('UPDATE chat_sessions SET preview=? WHERE ' + where).run(
              codec.seal(label(session, 'preview'), preview(message.content)),
              ...scope,
            )
        })
      },
    }
  }
  function list(before = Number.MAX_SAFE_INTEGER) {
    const rows = db
      .prepare(
        'SELECT * FROM chat_sessions WHERE owner=? AND agent=? AND latest<? ORDER BY latest DESC LIMIT ?',
      )
      .all(owner, agent, before, limit + 1)
    const items = rows.slice(0, limit).map((row) => {
      const session = String(row.session)
      return {
        session,
        title: codec.open<string>(label(session, 'title'), row.title as Uint8Array),
        preview: codec.open<string>(label(session, 'preview'), row.preview as Uint8Array),
        updatedAt: Number(row.updated),
      }
    })
    return { items, ...(rows.length > limit && { before: Number(rows[limit - 1]!.latest) }) }
  }
  function latest() {
    const first = list().items[0]
    if (first) return { session: first.session, preview: first.preview, updatedAt: first.updatedAt }
  }
  function read(
    session: string,
    before = Number.MAX_SAFE_INTEGER,
  ): { messages: ChatMessage[]; before?: number } | undefined {
    const scope = [owner, agent, session]
    if (!db.prepare('SELECT 1 FROM chat_sessions WHERE ' + where).get(...scope)) return
    const rows = db
      .prepare(
        `SELECT seq,id,turn,length(body) AS bytes FROM chat_messages WHERE ${where} AND seq<? ORDER BY seq DESC LIMIT ?`,
      )
      .all(...scope, before, limit * 2 + 1)
    const messages: ChatMessage[] = []
    let bytes = 0
    for (const [i, row] of rows.entries()) {
      bytes += Number(row.bytes)
      if (i > 0 && row.turn !== rows[i - 1]!.turn && (i >= limit * 2 || bytes > 2 * 1024 * 1024))
        return { messages, before: Number(rows[i - 1]!.seq) }
      const body = db.prepare('SELECT body FROM chat_messages WHERE seq=?').get(row.seq!)!.body
      messages.unshift(codec.open<ChatMessage>(label(session, String(row.id)), body as Uint8Array))
    }
    return { messages }
  }
  function remove(session: string) {
    const removed =
      db.prepare('DELETE FROM chat_sessions WHERE ' + where).run(owner, agent, session).changes ===
      1
    if (removed) hooks.remove?.(session)
    return removed
  }
  function removeAgent() {
    return Number(
      db.prepare('DELETE FROM chat_sessions WHERE owner=? AND agent=?').run(owner, agent).changes,
    )
  }
  function submitted(id: string) {
    return !!db
      .prepare('SELECT 1 FROM chat_messages WHERE owner=? AND agent=? AND turn=? LIMIT 1')
      .get(owner, agent, id)
  }
  return { begin, latest, list, read, remove, removeAgent, submitted }
}
