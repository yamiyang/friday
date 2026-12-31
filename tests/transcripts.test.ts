import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { toUSVString } from 'node:util'
import { afterEach, expect, test } from 'vitest'
import { transcriptSchema, transcripts } from '../server/transcripts'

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
const usage = { used: 18, steps: 2 }
const text = (value: string) => ({ type: 'text', text: value })
const tool = {
  type: 'tool',
  id: randomUUID(),
  name: 'fs.read',
  args: { path: 'personal_file_name' },
}
const session = randomUUID()
type History = ReturnType<typeof transcripts>
function complete(store: History, message: string, output: string, id = session) {
  const turn = store.begin(id, message)
  turn.event(text(output))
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
  turn.event({ type: 'thinking' })
  turn.event({ type: 'reasoning', text: 'hidden internal trace' })
  turn.event(text('First '))
  turn.event(text('check.'))
  turn.event(tool)
  turn.event({ ...tool, type: 'approval' })
  turn.event({ type: 'result', name: tool.name, id: tool.id, result: 'private result' })
  turn.event(text(response))
  turn.finish(done, response)
  const again = f.restart()
  const preview = { session, preview: request, updatedAt: expect.any(Number) }
  expect(again.latest()).toEqual(preview)
  expect(again.list()).toEqual({ items: [{ ...preview, title: request }] })
  expect(again.read(session)).toEqual({
    turns: [
      {
        message: request,
        createdAt: expect.any(Number),
        thinking: false,
        usage,
        parts: [
          text('First check.'),
          { ...tool, status: 'done', result: 'private result' },
          text(response),
        ],
      },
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
  expect(again.list().items[0]).toEqual({ ...preview, title: request, preview: 'next' })
})

test('partially completed work survives a crash without leaving active approvals or reaching the next prompt', () => {
  const f = fixture(),
    a = f.store()
  complete(a, 'before', 'complete')
  const pending = a.begin(session, 'unfinished')
  pending.event(text('preface'))
  pending.event(tool)
  pending.event({ ...tool, type: 'approval' })
  const b = f.restart()
  expect(b.read(session)!.turns[1]).toEqual({
    createdAt: expect.any(Number),
    message: 'unfinished',
    thinking: false,
    parts: [text('preface')],
    error: 'INTERRUPTED_TOOL',
  })
  const denied = b.begin(session, 'denied write')
  expect(denied).not.toHaveProperty('previous')
  denied.event(tool)
  denied.event({ ...tool, type: 'approval' })
  denied.finish({ type: 'error', code: 'DENIED' })
  const failed = b.begin(session, 'failed reply')
  failed.event(text('partial'))
  failed.finish({ type: 'error', code: 'PROVIDER_NETWORK' })
  const abort = b.begin(session, 'dropped')
  abort.finish({ type: 'error', code: 'DISCONNECTED' })
  expect(b.read(session)!.turns.map((t) => t.error)).toEqual([
    undefined,
    'INTERRUPTED_TOOL',
    'DENIED',
    'PROVIDER_NETWORK',
    'INTERRUPTED',
  ])
  expect(b.read(session)!.turns[3]?.parts).toEqual([text('partial')])
  complete(f.restart(), 'after', 'good')
})
test('preserves multiple tool results after interruption but skips incomplete tools and keeps messages inert', () => {
  const f = fixture(),
    a = f.store()
  const turn = a.begin(session, 'review')
  const other = { ...tool, id: randomUUID(), name: 'sandbox.exec', args: { command: 'pwd' } }
  turn.event(tool)
  turn.event({ type: 'result', name: tool.name, id: tool.id, result: '', failed: true })
  turn.event(text('intermediate'))
  turn.event(other)
  turn.event({ type: 'result', name: other.name, id: other.id, result: '/fixture' })
  const b = f.restart()
  expect(b.read(session)!.turns[0]?.parts).toEqual([
    { ...tool, status: 'done', result: '', failed: true },
    text('intermediate'),
    { ...other, status: 'done', result: '/fixture' },
  ])
  expect(b.begin(session, 'next')).not.toHaveProperty('previous')
})
test('isolates owners, agents, conversations and browser references and deletes through foreign keys', () => {
  const f = fixture(),
    a = f.store(),
    b = f.store('browser', 'another'),
    c = f.store('another')
  const other = randomUUID()
  for (const [i, db] of [a, b, c].entries()) {
    complete(db, 'user' + i, 'reply' + i)
    expect(db.read(session)!.turns).toHaveLength(1)
  }
  complete(a, 'topic', 'other reply', other)
  const next = f.store('browser', 'default')
  expect(next.read(session)!.turns[0]?.message).toBe('user0')
  complete(next, 'new provider', 'new reply')
  complete(a, 'back', 'fresh reply')
  expect(a.remove(session)).toBe(true)
  expect(a.read(session)).toBeUndefined()
  expect(a.latest()!.session).toEqual(other)
  expect(b.read(session)!.turns[0]?.message).toBe('user1')
  expect(c.read(session)!.turns[0]?.message).toBe('user2')
  const last = b.begin(session, 'another tool')
  last.event(tool)
  last.event({ type: 'result', id: tool.id, name: tool.name, result: 'ok' })
  last.finish(done, 'ok')
  f.db.exec('DELETE FROM agents')
  for (const table of ['conversations', 'messages', 'tool_calls'])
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
  expect(b.read(session)!.turns[0]).toMatchObject({ message, parts: [text(huge)] })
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
  expect(turns.turns).toHaveLength(20)
  const early = a.read(session, turns.before)!
  expect(early.before).toBeUndefined()
  expect([...early.turns, ...turns.turns].map((t) => t.message)).toEqual(
    Array.from({ length: 25 }, (_, i) => 'chat ' + i),
  )
  expect(a.read(session, 1)).toEqual({ turns: [] })
})
test('bounds page bytes even when tool results dominate and keeps each turn intact', () => {
  const f = fixture(),
    a = f.store()
  for (let i = 0; i < 4; i++) {
    const turn = a.begin(session, 'turn ' + i)
    turn.event(tool)
    turn.event({ type: 'result', id: tool.id, name: tool.name, result: 'x'.repeat(810000) })
    turn.finish(done, 'OK')
  }
  const newest = a.read(session)!
  expect(newest.turns.map((t) => t.message)).toEqual(['turn 2', 'turn 3'])
  expect(a.read(session, newest.before)!.turns.map((t) => t.message)).toEqual(['turn 0', 'turn 1'])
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
  expect(a.read(session)!.turns).toHaveLength(1)
})
test('rejects unknown, mismatched, and duplicate tool results without changing history', () => {
  const a = fixture().store()
  const writer = a.begin(session, 'tool check')
  const result = { type: 'result', id: tool.id, name: tool.name, result: 'ok' }
  expect(() => writer.event(result)).toThrow('INVALID_RESULT')
  writer.event(tool)
  expect(() => writer.event({ ...result, name: 'other' })).toThrow('INVALID_RESULT')
  writer.event(result)
  expect(() => writer.event(result)).toThrow('INVALID_RESULT')
  writer.finish(done, 'answer')
  expect(a.read(session)!.turns[0]!.parts).toEqual([
    { ...tool, result: 'ok', status: 'done' },
    text('answer'),
  ])
})
test('a completed turn rejects late chunks and terminal events without changing its content', () => {
  const a = fixture().store()
  const writer = a.begin(session, 'question')
  writer.event(text('clean'))
  writer.finish(done, 'clean')
  expect(() => writer.event(text('x'.repeat(17000)))).toThrow('STALE_TURN')
  expect(() => writer.finish(done, 'late')).toThrow('STALE_TURN')
  expect(a.read(session)!.turns[0]!.parts).toEqual([text('clean')])
  complete(a, 'next', 'reply')
})
test('empty or missing final answers cannot be replayed', () => {
  const a = fixture().store()
  a.begin(session, 'empty').finish(done, '   ')
  a.begin(session, 'missing').finish(done)
  expect(a.read(session)!.turns.map((t) => t.error)).toEqual(['INTERRUPTED', 'INTERRUPTED'])
  complete(a, 'again', 'reply')
})
test('binds encrypted rows to their scope and rolls back failed writes atomically', () => {
  const f = fixture(),
    a = f.store()
  complete(a, 'unchanged', 'before')
  const other = randomUUID()
  complete(a, 'other', 'reply', other)
  f.db.exec(
    "CREATE TRIGGER reject_finish BEFORE UPDATE ON messages WHEN new.seq=3 AND length(old.body)>0 BEGIN SELECT RAISE(ABORT,'write failed'); END",
  )
  const interrupted = a.begin(session, 'failed commit')
  expect(() => interrupted.finish(done, 'discard')).toThrow()
  expect(() => interrupted.finish(done, 'discard')).toThrow('STALE_TURN')
  expect(a.read(session)!.turns.at(-1)!.error).toBe('INTERRUPTED')
  expect(a.read(session)!.turns[0]!.message).toEqual('unchanged')
  f.db.exec(
    'DROP TRIGGER reject_finish; UPDATE messages SET body=(SELECT body FROM messages ORDER BY seq DESC LIMIT 1)',
  )
  expect(() => a.read(other)).toThrow()
})

test('timeouts after tool dispatch keep the side effect warning even before the first result', () => {
  const a = fixture().store()
  const pending = a.begin(session, 'write to disk')
  pending.event(tool)
  pending.finish({ type: 'error', code: 'TIMEOUT' })
  const empty = a.begin(session, 'before tool')
  empty.finish({ type: 'error', code: 'TIMEOUT' })
  expect(a.read(session)!.turns.map((t) => t.error)).toEqual(['INTERRUPTED_TOOL', 'TIMEOUT'])
})

test('saves system messages, titles and the explanation of a failure as separate fields', () => {
  const f = fixture()
  const session = randomUUID()
  const turn = f.store().begin(session, 'hi')
  const id = randomUUID()
  turn.event({ type: 'system', text: 'Condensing' })
  turn.event({ type: 'system', text: '…' })
  turn.event(text('Answer'))
  turn.event({ type: 'tool', id, name: 'look', title: 'Look', args: {} })
  turn.event({ type: 'result', id, name: 'look', result: 'ok' })
  turn.finish({ type: 'error', code: 'NEW_CODE', text: 'Try later.', retry: true })
  expect(f.restart().read(session)!.turns[0]).toMatchObject({
    parts: [
      { type: 'system', text: 'Condensing…' },
      text('Answer'),
      { type: 'tool', id, name: 'look', title: 'Look', result: 'ok' },
    ],
    error: 'NEW_CODE',
    errorText: 'Try later.',
    retry: true,
  })
})
