import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { toUSVString } from 'node:util'
import { afterEach, expect, test } from 'vitest'
import { transcriptSchema, transcripts } from '../server/conversation/transcripts'

const key = randomBytes(32)
function codec() {
  return {
    seal(label: string, value: unknown) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(label))
      return Buffer.concat([
        nonce,
        cipher.update(JSON.stringify(value)),
        cipher.final(),
        cipher.getAuthTag(),
      ])
    },
    open<T>(label: string, data: Uint8Array): T {
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      cipher.setAAD(Buffer.from(label))
      cipher.setAuthTag(data.subarray(-16))
      return JSON.parse(
        Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString(),
      )
    },
  }
}
const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'chat-db-'))
  const path = join(root, 'agent.db')
  function start() {
    const conn = new DatabaseSync(path)
    conn.exec(
      'PRAGMA foreign_keys = ON; CREATE TABLE IF NOT EXISTS agents(owner TEXT, id TEXT, PRIMARY KEY(owner,id));',
    )
    conn.exec(transcriptSchema)
    return conn
  }
  let db = start()
  cleanup.push(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  function store(owner = 'browser', agent = 'default') {
    db.prepare('INSERT OR IGNORE INTO agents VALUES (?,?)').run(owner, agent)
    return transcripts(db, owner, agent, codec())
  }
  function restart() {
    db.close()
    db = start()
    return store()
  }
  return {
    path,
    get db() {
      return db
    },
    store,
    restart,
  }
}
const done = { type: 'done', steps: 2, used: 18 }

const session = randomUUID()
type History = ReturnType<typeof transcripts>
function complete(store: History, message: string, output: string, id = session) {
  const turn = store.begin(id, message)

  turn.finish(done, output)
  expect(turn).not.toHaveProperty('previous')
}

test('persists ordered plaintext views inside an encrypted SQLite file without rebuilding any model inputs', () => {
  const f = fixture(),
    store = f.store()
  expect(store.latest()).toBeUndefined()
  expect(store.list()).toEqual({ items: [] })
  expect(store.read(session)).toBeUndefined()
  expect(store.remove(session)).toBe(false)
  const request = 'private question 🦋'
  const response = 'private reply 🪲'
  const turn = store.begin(session, request)
  expect(turn).not.toHaveProperty('previous')
  turn.finish(done, response)
  const again = f.restart()
  const preview = { session, preview: response, updatedAt: expect.any(Number) }
  expect(again.latest()).toEqual(preview)
  expect(again.list()).toEqual({ items: [{ ...preview, title: request }] })
  expect(again.read(session)).toEqual({
    messages: [
      expect.objectContaining({ content: request, senderId: 'self' }),
      expect.objectContaining({ content: response, senderId: 'default' }),
    ],
  })
  expect(again.latest()!.updatedAt).toBeLessThanOrEqual(Math.floor(Date.now() / 1000))
  const raw = readFileSync(f.path)
  for (const marker of [
    'private question',
    'private reply',
    'personal_file_name',
    'private result',
    'First check.',
    'hidden internal trace',
  ])
    expect(raw.includes(marker)).toBe(false)
  complete(again, 'next', 'again')
  expect(again.list().items[0]).toEqual({ ...preview, title: request, preview: 'again' })
})

test('partially completed work survives a crash without leaving active approvals or reaching the next prompt', () => {
  const f = fixture(),
    a = f.store()
  complete(a, 'before', 'complete')
  const pending = a.begin(session, 'unfinished')
  expect(pending).not.toHaveProperty('event')
  const b = f.restart()
  expect(b.read(session)!.messages[3]).toMatchObject({ content: '', error: 'INTERRUPTED' })
  const denied = b.begin(session, 'denied write')
  expect(denied).not.toHaveProperty('previous')

  denied.finish({ type: 'error', code: 'DENIED' })
  const failed = b.begin(session, 'failed reply')

  failed.finish({ type: 'error', code: 'PROVIDER_NETWORK' })
  const abort = b.begin(session, 'dropped')
  abort.finish({ type: 'error', code: 'DISCONNECTED' })
  expect(
    b
      .read(session)!
      .messages.filter((m) => m.senderId !== 'self')
      .map((m) => m.error),
  ).toEqual([undefined, 'INTERRUPTED', 'DENIED', 'PROVIDER_NETWORK', 'INTERRUPTED'])
  expect(b.read(session)!.messages.at(-1)!.content).toBe('')
  complete(f.restart(), 'after', 'good')
})

test('isolates owners, agents, conversations and browser references and deletes through foreign keys', () => {
  const f = fixture(),
    a = f.store(),
    b = f.store('browser', 'another'),
    c = f.store('another')
  const other = randomUUID()
  for (const [i, db] of [a, b, c].entries()) {
    complete(db, 'user' + i, 'reply' + i)
    expect(db.read(session)!.messages).toHaveLength(2)
  }
  complete(a, 'topic', 'other reply', other)
  const next = f.store('browser', 'default')
  expect(next.read(session)!.messages[0]?.content).toBe('user0')
  complete(next, 'new provider', 'new reply')
  complete(a, 'back', 'fresh reply')
  expect(a.remove(session)).toBe(true)
  expect(a.read(session)).toBeUndefined()
  expect(a.latest()!.session).toEqual(other)
  expect(b.read(session)!.messages[0]?.content).toBe('user1')
  expect(c.read(session)!.messages[0]?.content).toBe('user2')
  const last = b.begin(session, 'another tool')

  last.finish(done, 'ok')
  f.db.exec('DELETE FROM agents')
  for (const table of ['chat_sessions', 'chat_messages'])
    expect(f.db.prepare('SELECT count(*) AS n FROM ' + table).get()!.n).toBe(0)
})
test('retains full responses and clips previews without splitting Unicode', () => {
  const f = fixture(),
    a = f.store()
  const message = '🪲'.repeat(200)
  const huge = '"🚀\n'.repeat(20000)
  complete(a, message, huge)
  const b = f.restart()
  const clip = b.latest()!.preview
  expect(clip.length).toBeLessThan(250)
  expect(clip.endsWith('…')).toBe(true)
  expect(toUSVString(clip)).toBe(clip)
  expect(b.read(session)!.messages.map((m) => m.content)).toEqual([message, huge])
})
test('paginates conversations and chronological turns with monotonic cursors even within one second', () => {
  const f = fixture(),
    a = f.store()
  const sessions = Array.from({ length: 25 }, () => randomUUID())
  for (const [i, id] of sessions.entries()) complete(a, 'question ' + i, 'reply ' + i, id)
  const page = a.list()
  expect(page.items).toHaveLength(20)
  expect(page.before).toEqual(expect.any(Number))
  const older = a.list(page.before)
  expect(older.before).toBeUndefined()
  expect([...page.items, ...older.items].map((t) => t.session)).toEqual([...sessions].reverse())
  for (let i = 0; i < 25; i++) complete(a, 'chat ' + i, 'yes', session)
  const turns = a.read(session)!
  expect(turns.messages).toHaveLength(40)
  const early = a.read(session, turns.before)!
  expect(early.before).toBeUndefined()
  expect(
    [...early.messages, ...turns.messages]
      .filter((m) => m.senderId === 'self')
      .map((m) => m.content),
  ).toEqual(Array.from({ length: 25 }, (_, i) => 'chat ' + i))
  expect(a.read(session, 1)).toEqual({ messages: [] })
})
test('bounds page bytes even for large responses and keeps each turn intact', () => {
  const f = fixture(),
    a = f.store()
  for (let i = 0; i < 4; i++) {
    const turn = a.begin(session, 'turn ' + i)
    turn.finish(done, 'x'.repeat(810000))
  }
  const newest = a.read(session)!
  expect(newest.messages.filter((m) => m.senderId === 'self').map((m) => m.content)).toEqual([
    'turn 2',
    'turn 3',
  ])
  expect(
    a
      .read(session, newest.before)!
      .messages.filter((m) => m.senderId === 'self')
      .map((m) => m.content),
  ).toEqual(['turn 0', 'turn 1'])
})
test('stale writers cannot overwrite a newer turn or put back a deleted conversation', () => {
  const f = fixture(),
    a = f.store()
  const slow = a.begin(session, 'first')
  complete(a, 'later', 'answer')
  expect(() => slow.finish(done, 'old')).toThrow()
  const live = a.begin(session, 'gone')
  a.remove(session)
  expect(() => live.finish(done, 'unexpected')).toThrow()
  expect(a.read(session)).toBeUndefined()
  complete(a, 'new', 'answer')
  expect(() => live.finish(done, 'old')).toThrow()
  expect(a.read(session)!.messages).toHaveLength(2)
})

test('a completed turn rejects late chunks and terminal events without changing its content', () => {
  const a = fixture().store()
  const writer = a.begin(session, 'question')

  writer.finish(done, 'clean')

  expect(() => writer.finish(done, 'late')).toThrow('STALE_TURN')
  expect(a.read(session)!.messages[1]!.content).toBe('clean')
  complete(a, 'next', 'reply')
})
test('empty or missing final answers cannot be replayed', () => {
  const a = fixture().store()
  a.begin(session, 'empty').finish(done, '   ')
  a.begin(session, 'missing').finish(done)
  expect(
    a
      .read(session)!
      .messages.filter((m) => m.senderId !== 'self')
      .map((m) => m.error),
  ).toEqual(['INTERRUPTED', 'INTERRUPTED'])
  complete(a, 'again', 'reply')
})
test('binds encrypted rows to their scope and rolls back failed writes atomically', () => {
  const f = fixture(),
    a = f.store()
  complete(a, 'unchanged', 'before')
  const other = randomUUID()
  complete(a, 'other', 'reply', other)
  f.db.exec(
    "CREATE TRIGGER reject_finish BEFORE UPDATE ON chat_messages WHEN new.seq=6 AND length(old.body)>0 BEGIN SELECT RAISE(ABORT,'write failed'); END",
  )
  const interrupted = a.begin(session, 'failed commit')
  expect(() => interrupted.finish(done, 'discard')).toThrow()
  expect(() => interrupted.finish(done, 'discard')).toThrow('STALE_TURN')
  expect(a.read(session)!.messages.at(-1)!.error).toBe('INTERRUPTED')
  expect(a.read(session)!.messages[0]!.content).toEqual('unchanged')
  f.db.exec(
    'DROP TRIGGER reject_finish; UPDATE chat_messages SET body=(SELECT body FROM chat_messages ORDER BY seq DESC LIMIT 1)',
  )
  expect(() => a.read(other)).toThrow()
})

test('keeps only the terminal recovery action and error text', () => {
  const a = fixture().store()
  a.begin(session, 'q').finish({ type: 'error', code: 'NEW_CODE', text: 'Try later.', retry: true })
  a.begin(session, 'more').finish({ type: 'error', code: 'NETWORK', resume: 'continue' })
  a.begin(session, 'stop').finish({ type: 'error', code: 'STOP' })
  const { messages } = a.read(session)!
  expect(messages[1]).toMatchObject({ error: 'NEW_CODE', errorText: 'Try later.', retry: true })
  expect(messages[3]).toMatchObject({ resume: 'continue' })
  expect(messages[5]).toMatchObject({ status: 'stopped' })
})
