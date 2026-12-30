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
const scope = randomUUID()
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
  function store(owner = 'browser', agent = 'default', revision = scope) {
    db.prepare('INSERT OR IGNORE INTO agents VALUES (?,?)').run(owner, agent)
    return transcripts(db, owner, agent, codec(), revision)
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
  return turn.previous
}

test('persists ordered plaintext views inside an encrypted SQLite file and restores only completed model answers', () => {
  const f = fixture(),
    store = f.store()
  expect(store.latest()).toBeUndefined()
  expect(store.list()).toEqual({ items: [] })
  expect(store.read(session)).toBeUndefined()
  expect(store.remove(session)).toBe(false)
  const request = 'private question 🦋'
  const response = 'private reply 🪲'
  const turn = store.begin(session, request)
  expect(turn.previous).toEqual([])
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
  expect(complete(again, 'next', 'again')).toEqual([{ user: request, assistant: response }])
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
  expect(denied.previous).toEqual([{ user: 'before', assistant: 'complete' }])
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
  expect(complete(f.restart(), 'after', 'good')).toEqual([
    { user: 'before', assistant: 'complete' },
  ])
})
test('preserves multiple tool results after interruption but skips incomplete tools and keeps messages inert', () => {
  const f = fixture(),
    a = f.store()
  const turn = a.begin(session, 'review')
  const other = { ...tool, id: randomUUID(), name: 'sandbox.exec', args: { command: 'pwd' } }
  turn.event(tool)
  turn.event({ type: 'result', name: tool.name, id: tool.id, result: '' })
  turn.event(text('intermediate'))
  turn.event(other)
  turn.event({ type: 'result', name: other.name, id: other.id, result: '/fixture' })
  const b = f.restart()
  expect(b.read(session)!.turns[0]?.parts).toEqual([
    { ...tool, status: 'done', result: '' },
    text('intermediate'),
    { ...other, status: 'done', result: '/fixture' },
  ])
  expect(b.begin(session, 'next').previous).toEqual([])
})
test('isolates owners, agents, conversations and provider revisions and deletes through foreign keys', () => {
  const f = fixture(),
    a = f.store(),
    b = f.store('browser', 'another'),
    c = f.store('another')
  const other = randomUUID()
  for (const [i, db] of [a, b, c].entries()) {
    expect(complete(db, 'user' + i, 'reply' + i)).toEqual([])
    expect(db.read(session)!.turns).toHaveLength(1)
  }
  expect(complete(a, 'topic', 'other reply', other)).toEqual([])
  const next = f.store('browser', 'default', randomUUID())
  expect(next.read(session)!.turns[0]?.message).toBe('user0')
  expect(complete(next, 'new provider', 'new reply')).toEqual([])
  expect(complete(a, 'back', 'fresh reply')).toEqual([])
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
  for (const table of ['conversations', 'messages', 'tool_calls', 'summaries'])
    expect(f.db.prepare('SELECT count(*) AS n FROM ' + table).get()!.n).toBe(0)
})
test('summarizes only successful earlier exchanges, preserving exact recent pairs and unabridged history', () => {
  const f = fixture(),
    a = f.store()
  for (let i = 0; i < 32; i++) complete(a, 'Question ' + i, 'Answer ' + i)
  const earlier = f.restart().begin(session, 'again').previous
  expect(earlier).toHaveLength(13)
  expect(earlier.at(-1)).toEqual({ user: 'Question 31', assistant: 'Answer 31' })
  expect(earlier[0]!.user).toContain('Question 0')
  expect(earlier[0]!.assistant).toContain('Answer 19')
  expect(earlier.slice(1)).toEqual(
    Array.from({ length: 12 }, (_, i) => ({
      user: 'Question ' + (20 + i),
      assistant: 'Answer ' + (20 + i),
    })),
  )
  expect(f.db.prepare('SELECT count(*) AS n FROM summaries').get()!.n).toBe(1)
})
test('switching profiles invalidates previous context even if the intervening request fails', () => {
  const f = fixture()
  const a = f.store()
  complete(a, 'prior scope', 'prior response')
  const b = f.store('browser', 'default', randomUUID())
  const changed = b.begin(session, 'new profile')
  expect(changed.previous).toEqual([])
  changed.finish({ type: 'error', code: 'PROVIDER_RESPONSE' })
  expect(complete(f.restart(), 'switched back', 'new reply')).toEqual([])
  expect(
    f
      .store()
      .read(session)!
      .turns.map((t) => t.message),
  ).toEqual(['prior scope', 'new profile', 'switched back'])
})
test('limits large contexts, retains full responses and clips previews without splitting Unicode', () => {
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
  const previous = complete(b, 'hi', 'there')
  expect(JSON.stringify(previous).length).toBeLessThanOrEqual(24000)
  expect(previous[0]!.assistant.endsWith('…')).toBe(true)
  expect(toUSVString(previous[0]!.assistant)).toBe(previous[0]!.assistant)
  expect(b.read(session)!.turns[0]).toMatchObject({ message, parts: [text(huge)] })
  for (let i = 0; i < 16; i++) complete(b, '\u0001'.repeat(11000), huge)
  const bounded = b.begin(session, 'again').previous
  expect(JSON.stringify(bounded).length).toBeLessThanOrEqual(24000)
  expect(bounded.at(-1)!.user.endsWith('…')).toBe(true)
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
  expect(complete(a, 'new', 'answer')).toEqual([])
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
  expect(complete(a, 'next', 'reply')).toEqual([{ user: 'question', assistant: 'clean' }])
})
test('model clients may edit their copy of previous messages without affecting subsequent requests', () => {
  const a = fixture().store()
  complete(a, 'question', 'answer')
  const writer = a.begin(session, 'followup')
  writer.previous[0]!.assistant = 'replaced'
  writer.finish(done, 'reply')
  expect(complete(a, 'again', 'end')).toEqual([
    { user: 'question', assistant: 'answer' },
    { user: 'followup', assistant: 'reply' },
  ])
})
test('empty or missing final answers cannot be replayed', () => {
  const a = fixture().store()
  a.begin(session, 'empty').finish(done, '   ')
  a.begin(session, 'missing').finish(done)
  expect(a.read(session)!.turns.map((t) => t.error)).toEqual(['INTERRUPTED', 'INTERRUPTED'])
  expect(complete(a, 'again', 'reply')).toEqual([])
})
test('binds encrypted rows to their scope and rolls back failed writes atomically', () => {
  const f = fixture(),
    a = f.store()
  complete(a, 'unchanged', 'before')
  const other = randomUUID()
  complete(a, 'other', 'reply', other)
  f.db.exec(
    "CREATE TRIGGER reject_summary BEFORE UPDATE ON summaries BEGIN SELECT RAISE(ABORT,'write failed'); END",
  )
  const interrupted = a.begin(session, 'failed commit')
  expect(() => interrupted.finish(done, 'discard')).toThrow()
  expect(() => interrupted.finish(done, 'discard')).toThrow('STALE_TURN')
  expect(a.read(session)!.turns.at(-1)!.error).toBe('INTERRUPTED')
  expect(a.begin(session, 'retry').previous).toEqual([{ user: 'unchanged', assistant: 'before' }])
  f.db.exec('UPDATE messages SET body=(SELECT body FROM messages ORDER BY seq DESC LIMIT 1)')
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

test('Being observations commit with delivery, merge concurrent sessions and roll back stale effects', () => {
  const f = fixture(),
    log = f.store()
  const a = log.begin(session, 'first'),
    b = log.begin(randomUUID(), 'second')
  const delivered = { finished: 1, strategy: 'direct', outcome: 'delivered' } as const
  a.being.append(delivered)
  b.being.append({ ...delivered, finished: 2 })
  expect(a.being.read()).toEqual([])
  b.finish(done, 'ok')
  a.finish({ type: 'error', code: 'DISCONNECTED' })
  expect(a.being.read()).toEqual([
    { ...delivered, finished: 2 },
    { ...delivered, outcome: 'stopped' },
  ])
  const stale = log.begin(session, 'old')
  stale.being.append(delivered)
  log.begin(session, 'new')
  expect(() => stale.finish(done, 'late')).toThrow('STALE_TURN')
  expect(stale.being.read()).toHaveLength(2)
})
