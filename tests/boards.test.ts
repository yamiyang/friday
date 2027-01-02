import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'
import { cards } from '../server/cards/catalog'
import { activity, idle, publicState, sessionState } from '../server/cards/being'
import { boardSchema, createBoards } from '../server/cards/boards'
import { openLibrary, saveModelProfile } from '@kinyo/being/client'
import { openAgentStore } from '../server/agent-store'
import { parseBoard, renderCard } from '../packages/schema/src/index'
import { startChat } from '../server/host'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const owner = randomUUID()
const session = randomUUID()
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

type Line = { agent: string; session?: string; board: { data: any; cards: any[] } }
async function start(root?: string) {
  if (!root) {
    const fresh = (root = await mkdtemp(join(tmpdir(), 'friday-boards-')))
    cleanups.push(() => rm(fresh, { recursive: true, force: true }))
    await mkdir(join(root, 'web'))
    await writeFile(join(root, 'web', 'index.html'), '<html><head></head><body></body></html>')
  }
  const binding = { owner: digest(owner) }
  const transport = vi.fn<typeof fetch>(async () =>
    Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'hello' } }],
      usage: { completion_tokens: 7, prompt_tokens: 1 },
    }),
  )
  const model = { baseURL: 'https://model.invalid/v1', model: 'm', apiKey: randomUUID() }
  saveModelProfile(root, model)
  const host = await startChat(
    {
      FRIDAY_PERSONAL: '1',
      HOST: '127.0.0.1',
      PORT: '0',
      FRIDAY_CHAT_ORIGIN: 'http://127.0.0.1:0',
      FRIDAY_DB: join(root, 'data', 'messages.db'),
    },
    join(root, 'web'),
    { transport, beingHome: root, binding, env: {} },
  )
  const close = host.close
  let closing: Promise<void> | undefined
  host.close = () => (closing ??= close())
  cleanups.push(() => host.close())
  const base = 'http://127.0.0.1:' + host.port
  const post = (path: string, body: unknown, token = owner) =>
    fetch(base + path, {
      method: 'POST',
      headers: {
        origin: base,
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  const save = (body: object) => post('/local/v1/boards', body)
  async function follow(token = owner) {
    const response = await fetch(base + '/local/v1/boards', {
      headers: { authorization: 'Bearer ' + token },
    })
    const lines: Line[] = []
    let ended = false
    if (response.ok)
      void (async () => {
        let rest = ''
        try {
          for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
            const parts = (rest + chunk).split('\n')
            rest = parts.pop()!
            lines.push(...parts.map((line) => JSON.parse(line)))
          }
        } catch {
          // The host closed the stream.
        }
        ended = true
      })()
    const latest = (agent: string, session?: string) =>
      lines.findLast((line) => line.agent === agent && line.session === session)?.board
    return { response, lines, latest, ended: () => ended }
  }
  return { root, host, post, save, follow, transport, binding, model }
}
const memo = {
  data: { memo: ['buy milk'], being: { status: 'forged' } },
  cards: [{ slot: 'composer.top', ui: { type: 'text', text: '{{session.memo.0}}' } }],
}

test('a Being shows its state on its own and follows each turn live', async () => {
  const f = await start()
  const page = await f.follow()
  await vi.waitFor(() => expect(page.latest('default')).toBeDefined())
  expect(page.latest('default')!.cards).toEqual(cards)
  expect(page.latest('default')!.data).toEqual({ message: '', being: { name: 'Friday', bio: '' } })
  const run = await f.post('/local/default/v1/run', { session, message: 'hi' })
  expect(await run.text()).toContain('"type":"done"')
  await vi.waitFor(() => expect(page.latest('default')!.data.being.mood).toBeTruthy())
  const statuses = page.lines
    .filter((line) => line.session)
    .map((line) => line.board.data.being.status)
  expect(statuses[0]).toBe('思考中')
  expect(statuses).toContain('回复中')
  expect(statuses.at(-1)).toBe('')
  expect(page.latest('default', session)!.data.being).toMatchObject({
    steps: 1,
    tokens: 7,
    tool: '',
  })
  expect(page.latest('default')!.data.being).toEqual({
    name: 'Friday',
    bio: '',
    mood: expect.any(String),
    moodEmoji: '😊',
    energy: expect.any(Number),
    phase: '清醒',
  })
  // The details of a Being, such as its memories and budget, belong to the conversation.
  await vi.waitFor(() => expect(page.latest('default', session)!.data.being.at).toBeTruthy())
  expect(page.latest('default', session)!.data.being.budget.interactive).toBe('无限')
  // A page that opens later sees the finished turn, too.
  const second = await f.follow()
  await vi.waitFor(() => expect(second.latest('default', session)!.data.being.tokens).toBe(7))
  f.transport.mockRejectedValueOnce(new Error('offline'))
  await (await f.post('/local/default/v1/run', { session, message: 'again' })).text()
  await vi.waitFor(() =>
    expect(page.latest('default', session)!.data.being).toMatchObject({ status: '', tokens: 7 }),
  )
})

test('the owner designs public and session boards separately and they survive a restart', async () => {
  const f = await start()
  const page = await f.follow()
  await vi.waitFor(() => expect(page.lines).toHaveLength(1))
  const open = { data: { message: 'hi' }, cards: [] }
  expect((await f.save({ agent: 'default', board: open })).status).toBe(200)
  expect((await f.save({ agent: 'default', session, board: memo })).status).toBe(200)
  await vi.waitFor(() => expect(page.latest('default', session)).toBeDefined())
  expect(page.latest('default')).toMatchObject({ data: { message: 'hi' }, cards: [] })
  expect(page.latest('default', session)).toEqual({
    data: { memo: ['buy milk'], being: idle },
    cards: memo.cards,
  })
  const added = { id: randomUUID(), name: 'Ivy', gender: '', persona: 'Likes running' }
  await f.post('/local/v1/agents', { op: 'create', agent: added })
  await vi.waitFor(() => expect(page.latest(added.id)!.data.being.bio).toBe('Likes running'))
  await f.host.close()
  await vi.waitFor(() => expect(page.ended()).toBe(true))
  const db = new DatabaseSync(join(f.root, 'data', 'agent.db'), { readOnly: true })
  const stored = Buffer.concat(
    db
      .prepare('SELECT body FROM boards')
      .all()
      .map((r) => r.body as Uint8Array),
  )
  db.close()
  expect(stored.includes('buy milk')).toBe(false)
  const again = await start(f.root)
  const later = await again.follow()
  await vi.waitFor(() => expect(later.latest('default', session)!.data.memo).toEqual(['buy milk']))
  expect(later.latest('default')!.data.message).toBe('hi')
})

test('deleting a conversation removes its board, and bad requests change nothing', async () => {
  const f = await start()
  await (await f.post('/local/default/v1/run', { session, message: 'hi' })).text()
  await f.save({ agent: 'default', session, board: memo })
  await f.post('/local/v1/history', { op: 'delete', agent: 'default', session })
  const page = await f.follow()
  await vi.waitFor(() => expect(page.latest('default')).toBeDefined())
  expect(page.latest('default', session)).toBeUndefined()
  const count = page.lines.length
  for (const [body, status] of [
    [{ agent: 'default', board: { data: {}, cards: [{ slot: 'x' }] } }, 400],
    [{ agent: 'default', session: 'x', board: memo }, 400],
    [{ agent: 'default', board: memo, extra: 1 }, 400],
    [{ agent: '../x', board: memo }, 400],
    [{ agent: randomUUID(), board: memo }, 404],
  ] as const)
    expect((await f.save(body)).status).toBe(status)
  expect(page.lines).toHaveLength(count)
  expect((await f.follow(randomUUID())).response.status).toBe(403)
})

test('a newly paired browser ends the stream of the previous one', async () => {
  const f = await start()
  await (await f.post('/local/default/v1/run', { session, message: 'hi' })).text()
  const page = await f.follow()
  await vi.waitFor(() => expect(page.latest('default', session)).toBeDefined())
  const next = randomUUID()
  f.binding.owner = digest(next)
  const other = await f.follow(next)
  expect(other.response.status).toBe(200)
  await vi.waitFor(() => expect(other.latest('default')).toBeDefined())
  expect(other.latest('default', session)).toBeUndefined()
  await vi.waitFor(() => expect(page.ended()).toBe(true))
})

test('the supplied name badge stays steady through a turn and returns to the idle mood', () => {
  const badge = cards.find((card) => card.id === 'being.badge')!
  const view = (status: string, moodEmoji = '😌') =>
    renderCard(badge, {
      public: { being: { moodEmoji } },
      session: { being: { status } },
    })
  for (const status of ['思考中', '使用工具', '等待授权', '回复中']) {
    expect(view(status)).toMatchObject({ children: [{ text: '执行中' }] })
  }
  expect(view('')).toMatchObject({ children: [{ text: '😌' }] })
  expect(view('', '')).toBeUndefined()
})

test('maps native events and states to short labels', () => {
  const steps = [
    [{ type: 'reasoning' }, '思考中', ''],
    [{ type: 'tool', name: 'fs.read' }, '使用工具', 'fs.read'],
    [{ type: 'approval', name: 'sandbox.exec', title: 'Terminal' }, '等待授权', 'Terminal'],
    [{ type: 'approval', name: 'sandbox.exec' }, '等待授权', 'sandbox.exec'],
    [{ type: 'tool', name: 'x', title: 'X' }, '使用工具', 'X'],
    [{ type: 'result', name: 'x' }, '思考中', ''],
    [{ type: 'system' }, '思考中', ''],
    [{ type: 'text' }, '回复中', ''],
  ] as const
  let now = idle
  for (const [event, status, tool] of steps) {
    now = activity(now, event)
    expect(now).toMatchObject({ status, tool })
  }
  expect(activity(now, { type: 'text' })).toBe(now)
  const insight = {
    state: { emotion: 'new', fatigue: 2 },
    life: { phase: 'new' },
  } as unknown as Parameters<typeof sessionState>[0]
  expect(publicState({ name: 'A', persona: ' ' + 'x'.repeat(200) }, insight)).toEqual({
    name: 'A',
    bio: 'x'.repeat(120),
    mood: 'new',
    moodEmoji: '',
    phase: 'new',
    energy: 0,
  })
  const full = {
    at: 1,
    state: {
      emotion: 'calm',
      pleasure: 50,
      strategy: 'direct',
      reasoningEffort: 'medium',
      lastTurn: 'delivered',
      affect: { valence: 0, arousal: 0, control: 0, relief: 0, disappointment: 0 },
      mood: 0,
      reliability: 0.5,
      pressure: 0,
      fatigue: 0,
      drives: { curiosity: 0 },
      signals: { cost: 1 },
      alternatives: [{ strategy: 'direct', score: 0 }],
      preferences: { direct: 0 },
      tendencies: { direct: 0 },
    },
    recent: [],
    life: { phase: 'awake', contacts: 0, rests: 0, sleepHour: 3, timeZone: 'UTC' },
    balance: { interactive: 0, maintenance: 0, pending: null },
    critic: { dailyTokens: 0, remaining: 0 },
    learned: [],
    dreams: [],
    links: [],
  }
  expect(sessionState(full as unknown as Parameters<typeof sessionState>[0])).toMatchObject({
    memos: [],
  })
  const memos = [
    ...Array.from({ length: 12 }, (_, index) => ({
      id: 'm' + index,
      title: '任务 ' + index,
      notes: '说明 ' + index,
      status: index % 2 ? 'doing' : 'todo',
      priority: 2,
      due: index === 0 ? '2027-01-03' : null,
      tags: ['work'],
      session_id: 'session-1',
      updated_at: 1700000000000 + index,
    })),
    { id: 'done', title: '已完成', notes: '', status: 'done', priority: 1, due: null, tags: [], session_id: null, updated_at: 1 },
    { id: 'archived', title: '已归档', notes: '', status: 'archived', priority: 1, due: null, tags: [], session_id: null, updated_at: 1 },
  ]
  const withMemos = sessionState({ ...full, memos } as unknown as Parameters<typeof sessionState>[0])
  expect(withMemos.memos).toHaveLength(12)
  expect(withMemos.memos[0]).toEqual({
    id: 'm0',
    title: '任务 0',
    notes: '说明 0',
    status: 'todo',
    priority: 2,
    due: '2027-01-03',
    tags: ['work'],
    session_id: 'session-1',
    updated_at: 1700000000000,
  })
  expect(withMemos.memos.map((memo) => memo.id)).not.toContain('done')
  expect(withMemos.memos.map((memo) => memo.id)).not.toContain('archived')
  expect(publicState({ name: 'A', persona: '' }, { ...full, memos } as unknown as Parameters<typeof sessionState>[0])).not.toHaveProperty('memos')
  const moods = {
    excitement: '🤩',
    calm: '😌',
    satisfaction: '😊',
    frustration: '😣',
    relief: '😮‍💨',
    disappointment: '😞',
  }
  for (const [emotion, emoji] of Object.entries(moods)) {
    const state = {
      ...insight,
      state: { ...insight.state, emotion },
    } as unknown as Parameters<typeof sessionState>[0]
    expect(publicState({ name: 'A', persona: '' }, state).moodEmoji).toBe(emoji)
  }
})

test('the memory card shows active memos from memo.sqlite and hides done, archived and other Beings', async () => {
  const f = await start()
  const memoryCard = cards.find((card) => card.id === 'being.memory')!
  const fetchBoards = async () => {
    const response = await f.post('/local/v1/boards', { agent: 'default', session })
    const [open, own] = (await response.json()).boards as Line[]
    return { open: open!.board, own: own!.board }
  }
  const empty = await fetchBoards()
  expect(empty.open.data.being).not.toHaveProperty('memos')
  expect(empty.own.data.being.memos).toEqual([])
  expect(JSON.stringify(renderCard(memoryCard, { public: empty.open.data, session: empty.own.data }))).toContain('暂无手头备忘')

  const lib = openLibrary(f.root, {}, f.root)
  try {
    lib.memo.add('Friday', { title: '手头任务', notes: '整理议题', priority: 1, due: '2027-01-03', sessionId: session })
    const done = lib.memo.add('Friday', { title: '已完成任务', notes: '', status: 'done', sessionId: session })
    const archived = lib.memo.add('Friday', { title: '已归档任务', notes: '', sessionId: session })
    lib.memo.archive('Friday', archived.id)
    lib.memo.add('Other', { title: '别的 Being 的任务', notes: '', scope: 'being' })
    lib.memo.add('Friday', { title: '全局任务', notes: '共享', scope: 'being' })
    lib.memo.add('Friday', { title: '别的会话任务', notes: '', sessionId: randomUUID() })
    expect(done.status).toBe('done')
  } finally {
    lib.close()
  }
  const memoDb = new DatabaseSync(join(f.root, '.friday', 'being', 'memo.sqlite'))
  expect(memoDb.prepare('SELECT being,title,status FROM memos ORDER BY rowid').all()).toEqual([
    { being: 'Friday', title: '手头任务', status: 'todo' },
    { being: 'Friday', title: '已完成任务', status: 'done' },
    { being: 'Friday', title: '已归档任务', status: 'archived' },
    { being: 'Other', title: '别的 Being 的任务', status: 'todo' },
    { being: 'Friday', title: '全局任务', status: 'todo' },
    { being: 'Friday', title: '别的会话任务', status: 'todo' },
  ])
  memoDb.close()
  const filled = await fetchBoards()
  expect(filled.open.data.being).not.toHaveProperty('memos')
  expect(filled.own.data.being.memos).toEqual([
    expect.objectContaining({
      title: '手头任务',
      notes: '整理议题',
      status: 'todo',
      priority: 1,
      due: '2027-01-03',
      tags: [],
      session_id: session,
    }),
    expect.objectContaining({
      title: '全局任务',
      notes: '共享',
      status: 'todo',
      session_id: null,
    }),
  ])
  const view = JSON.stringify(renderCard(memoryCard, { public: filled.open.data, session: filled.own.data }))
  expect(view).toContain('手头备忘 · 2')
  expect(view).toContain('手头任务')
  expect(view).toContain('todo · P1')
  expect(view).toContain('截止 2027-01-03')
  expect(view).toContain('全局任务')
  expect(view).not.toContain('已完成任务')
  expect(view).not.toContain('已归档任务')
  expect(view).not.toContain('别的 Being 的任务')
  expect(view).not.toContain('别的会话任务')
  const other = await f.post('/local/v1/boards', { agent: 'default', session: randomUUID() })
  const [otherOpen, otherOwn] = (await other.json()).boards as Line[]
  expect(otherOwn!.board.data.being.memos).toEqual([
    expect.objectContaining({ title: '全局任务', session_id: null }),
  ])
  const otherView = JSON.stringify(renderCard(memoryCard, { public: otherOpen!.board.data, session: otherOwn!.board.data }))
  expect(otherView).toContain('手头备忘 · 1')
  expect(otherView).toContain('全局任务')
  expect(otherView).not.toContain('整理议题')
  expect(otherView).not.toContain('别的会话任务')
})

test('every supplied card is valid and shows a real Being without a gap', async () => {
  expect(new Set(cards.map(({ id }) => id)).size).toBe(cards.length)
  expect(parseBoard({ data: {}, cards })).toBeDefined()
  const f = await start()
  const answer = await f.post('/local/v1/boards', { agent: 'default', session })
  const [open, own] = (await answer.json()).boards as Line[]
  expect(open!.board.data.being).not.toHaveProperty('memory')
  expect(open!.board.data.being).not.toHaveProperty('memos')
  const boards = { public: open!.board.data, session: own!.board.data }
  const pages = cards.filter((card) => card.slot === 'panel')
  for (const card of pages) {
    const view = JSON.stringify(renderCard(card, boards))
    expect(view).toBeDefined()
    expect(view).not.toMatch(/\{\{|undefined|NaN| · "|"text":" /)
  }
  expect(JSON.stringify(renderCard(pages[0]!, boards))).toContain('还没有互动')
  // Another page, opened later, gets the details as well.
  const page = await f.follow()
  await vi.waitFor(() => expect(page.latest('default', session)).toEqual(own!.board))
  const next = randomUUID()
  await (await f.post('/local/default/v1/run', { session: next, message: 'hi' })).text()
  await vi.waitFor(() => expect(page.latest('default', next)!.data.being.turns).toBe(1))
})

test('the owner removes, rewrites and restores supplied cards while the rest follow the plugin', async () => {
  const f = await start()
  const page = await f.follow()
  await vi.waitFor(() => expect(page.latest('default')).toBeDefined())
  const shown = () => page.latest('default')!.cards
  const save = async (next: object[]) => {
    const lines = page.lines.length
    await f.save({ agent: 'default', board: { data: {}, cards: next } })
    await vi.waitFor(() => expect(page.lines.length).toBeGreaterThan(lines))
  }
  const [badge, about, ...pages] = cards
  const mine = { slot: 'panel', name: 'Mine', ui: { type: 'text', text: 'x' } }
  const edited = { ...about, ui: { type: 'text', text: '{{public.being.bio}}' } }
  await save([mine, edited, ...pages])
  expect(shown()).toEqual([edited, ...pages, mine])
  // A copy from before the cards had IDs counts as the supplied card.
  const { id, name, ...old } = badge!
  await save([old, about!, ...pages])
  expect(shown()).toEqual(cards)
  await save([])
  expect(shown()).toEqual([])
})

test('a Being that cannot be read never costs the answer of a turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'friday-boards-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const store = openAgentStore(root)
  cleanups.push(() => store.close())
  const boards = createBoards(
    store.db,
    () => {
      throw new Error('unreadable')
    },
    [],
  )
  const reply = { type: 'done', steps: 1, used: 2 }
  const browser = store.browser(owner)
  expect(await boards.turn(browser, 'default', session, async () => reply)).toBe(reply)
  await expect(
    boards.turn(browser, 'default', session, async () => {
      throw new Error('failed')
    }),
  ).rejects.toThrow('failed')
})


test('removeAgent clears board rows and in-memory live/snapshot state for that Being only', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE agents(owner TEXT, id TEXT, PRIMARY KEY(owner,id))')
  db.exec(boardSchema)
  const store = {
    owner: 'owner',
    codec: {
      seal: () => new Uint8Array(),
      open: <T,>() => ({}) as T,
    },
  }
  const b = createBoards(
    db,
    (_store, agent) => ({ identity: { name: agent, persona: '' } }),
    [],
  )
  const live = { steps: 1, used: 2, status: '', tool: '' }
  b.project(store as never, 'a', 's', live as never)
  b.project(store as never, 'b', 's', live as never)
  expect(b.removeAgent(store as never, 'a')).toBe(0)
  // The other Being's snapshot survives: refreshing its board still reports it.
  expect(JSON.stringify(b.refresh(store as never, 'b', 's'))).toContain('"steps":1')
  expect(JSON.stringify(b.refresh(store as never, 'a', 's'))).not.toContain('"steps":1')
})
