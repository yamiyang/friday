import type { Board } from '@friday/schema'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { BoardPair } from '../../src/direct'
import { cards as supplied } from '../../../../server/cards/catalog'
import { idle, publicState, sessionState, type Insight } from '../../../../server/cards/being'
import { Cards } from '../../src/cards/host/Cards'
import { absent, click, close, count, fill, focus, gone, press, see, shown, wheel } from './canvas'
import {
  app,
  deferred,
  fakeDirect,
  leave,
  leavePersonalMode,
  live,
  openRow,
  personalMode,
  publish,
  stubFetch,
  type FakeDirect,
} from './fixture'

const empty: Board = { data: {}, cards: [] }
const http = vi.fn<typeof fetch>()
let direct: FakeDirect
let stream: ReturnType<typeof stubFetch>
beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  direct = fakeDirect()
  stream = stubFetch(http)
})
afterEach(() => {
  leave()
  leavePersonalMode()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const peer = {
  pubkey: 'a'.repeat(64),
  name: 'Alice',
  messages: [{ id: '1', mine: false, text: 'hello', time: 1234 }],
  request: false,
  unread: 0,
}
const boards = (pair: Partial<BoardPair & { mine: Board }>) => ({
  ...peer,
  boards: { public: empty, session: empty, mine: empty, ...pair },
})
const value = async (label: string) => JSON.parse((await focus(label)).value)
const badge = (text: string): Board['cards'][number] => ({
  slot: 'name.right',
  ui: { type: 'badge', text, tone: 'info' },
})

it('shows the cards of a contact beside the name and above the composer, and updates them', async () => {
  app(direct)
  const status = { data: { status: '开会中' }, cards: [badge('{{public.status}}')] }
  const memo: Board = {
    data: { memo: ['带伞'] },
    cards: [{ slot: 'composer.top', ui: { type: 'text', text: '备忘：{{session.memo.0}}' } }],
  }
  publish(direct, [boards({ public: status, session: memo })])
  await openRow('Alice')
  await see('备忘：带伞')
  await see('开会中')
  const box = (el: Element) => el.getBoundingClientRect()
  const name = box((await shown('heading', 'Alice')).element())
  const mark = box(page.getByText('开会中', { exact: true }).element())
  expect(mark.left - name.right).toBeLessThan(20)
  expect(Math.abs(mark.top + mark.height / 2 - name.top - name.height / 2)).toBeLessThan(4)
  const input = box((await shown('textbox', '消息')).element())
  expect(box(page.getByText('备忘：带伞', { exact: true }).element()).bottom).toBeLessThan(
    input.top,
  )
  publish(direct, [boards({ public: { ...status, data: { status: '休息' } }, session: memo })])
  await see('休息')
  await gone('开会中')
  publish(direct, [{ ...peer, request: true }])
  await gone('休息')
  await absent('button', '卡片')
})

it('adds a memo card to one conversation, fills the blank JSON and sends it to that contact', async () => {
  app(direct)
  publish(direct, [boards({})])
  await openRow('Alice')
  await click('卡片')
  await see('所有人都能看到，消息中继也能读取。请勿填写敏感信息。')
  await click('仅此会话')
  await see('只有当前会话的对方能看到，内容端到端加密。')
  await click('备忘录')
  await see('已补好空白数据，填上内容就会显示。')
  expect(await value('数据 JSON')).toEqual({ memo: [''] })
  await fill('数据 JSON', '{"memo":["周五交稿","买票"]}')
  await see('· 周五交稿')
  await fill('数据 JSON', '{"memo":')
  await see('JSON 格式不正确，或内容过长。')
  await expect.element(await shown('button', '保存卡片')).toBeDisabled()
  await fill('数据 JSON', '{"memo":["周五交稿"]}')
  direct.show.mockRejectedValueOnce(new Error('offline'))
  wheel(5000, 'layer')
  await click('保存卡片')
  await see('保存失败，请检查连接后重试。')
  await click('保存卡片')
  await absent('dialog')
  await see('卡片已更新')
  const [board, target] = direct.show.mock.calls.at(-1)!
  expect(target).toBe(peer.pubkey)
  expect(board.data).toEqual({ memo: ['周五交稿'] })
  expect(board.cards.map((card) => card.name)).toEqual(['备忘录'])
})

it('edits my public board from my profile, including hand-written cards and my own `being` field', async () => {
  app(direct)
  direct.start.mock.calls[0]![0]({
    connected: true,
    peers: [],
    board: { data: { being: 'mine' }, cards: [badge('{{public.being}}'), badge('x')] },
  })
  await click(/^我的资料与设置/)
  await click('我的卡片')
  await absent('button', '仅此会话')
  expect(await value('数据 JSON')).toEqual({ being: 'mine' })
  await see('未命名 · 名字右侧')
  await click('移除卡片 2')
  await count('button', /^移除卡片/, 1)
  wheel(5000, 'layer')
  await click('展开自己写卡片')
  wheel(5000, 'layer')
  await fill('卡片 JSON', JSON.stringify([badge('{{public.song}}')]))
  wheel(5000, 'layer')
  await click('保存卡片')
  // Fields missing from hand-written cards are added before anything is published.
  await see('已按卡片补好空白数据，填好后再保存。')
  expect(direct.show).not.toHaveBeenCalled()
  wheel(5000, 'layer')
  await click('保存卡片')
  await absent('dialog')
  expect(direct.show).toHaveBeenCalledExactlyOnceWith(
    { data: { being: 'mine', song: '' }, cards: [badge('{{public.song}}')] },
    undefined,
  )
})

const friday = { id: 'default', name: 'Friday', gender: '', persona: '' }
const state = { model: { baseURL: 'http://localhost:1/v1', model: 'm' }, agents: [friday] }
const line = (board: Board, session?: string) =>
  JSON.stringify({ agent: 'default', session, board }) + '\n'
const thinking = (status: string): Board => ({
  data: { being: { status } },
  cards: [badge('{{session.being.status}}')],
})

it('follows a Being live, hides a status it can no longer trust and edits its session board', async () => {
  const session = crypto.randomUUID()
  personalMode()
  const history = { default: { session, preview: 'q', updatedAt: 1 } }
  http.mockResolvedValueOnce(Response.json({ ...state, history }))
  app(direct)
  await shown('button', /^Friday，/)
  await vi.waitFor(() => expect(stream.opened).toHaveBeenCalledOnce())
  // A line can arrive in pieces, and a bad board changes nothing.
  const text = line(thinking('思考中'), session)
  stream.push(text.slice(0, 20))
  stream.push(text.slice(20) + line({ data: {}, cards: [{}] } as never))
  http.mockResolvedValueOnce(Response.json({ messages: [] }))
  await openRow('Friday')
  await see('思考中')
  await click('卡片')
  await see(/在所有会话里展示的内容。being 下的内容由它的插件自动更新/)
  await click('仅此会话')
  await see(/只在当前会话里展示的内容。being 下的内容由它的插件自动更新/)
  expect(await value('数据 JSON')).toEqual({})
  await click('状态')
  expect(await value('数据 JSON')).toEqual({ status: '' })
  await fill('数据 JSON', '{"status":"专注"}')
  http.mockResolvedValueOnce(Response.json({ error: 'x' }, { status: 503 }))
  wheel(5000, 'layer')
  await click('保存卡片')
  await see('保存失败，请检查连接后重试。')
  http.mockResolvedValueOnce(Response.json({ ok: true }))
  await click('保存卡片')
  await absent('dialog')
  const [url, init] = http.mock.calls.at(-1)!
  expect(url).toBe('/local/v1/boards')
  const sent = JSON.parse(String(init!.body))
  expect(sent).toMatchObject({ agent: 'default', session, board: { data: { status: '专注' } } })
  expect(sent.board.cards).toHaveLength(2)
  // The stream ends, so the last status could be wrong from now on.
  stream.end()
  await gone('思考中')
  await vi.waitFor(() => expect(stream.opened).toHaveBeenCalledTimes(2), 5000)
  stream.push(line(thinking('回复中'), session))
  await see('回复中')
})

it('starts a session for a new conversation and saves the public board of a Being', async () => {
  personalMode()
  http.mockResolvedValueOnce(Response.json(state))
  const shell = app(direct)
  await openRow('Friday')
  await click('卡片')
  expect(shell.chat.value!.conversations.threads.value.default!.session).toBeTruthy()
  await click('留言')
  await fill('数据 JSON', '{"message":"在吗"}')
  await click('停用实时执行卡片')
  await click('停用历史过程入口')
  await click('启用实时执行卡片')
  expect(await value('数据 JSON')).toEqual({
    message: '在吗',
    disabledCards: ['execution-history'],
  })
  http.mockResolvedValueOnce(Response.json({ ok: true }))
  wheel(5000, 'layer')
  await click('保存卡片')
  await absent('dialog')
  const sent = JSON.parse(String(http.mock.calls.at(-1)![1]!.body))
  expect(sent).toMatchObject({ agent: 'default', board: { data: { message: '在吗' } } })
  expect(sent).not.toHaveProperty('session')
  // My own cards stay reachable while a Being is open.
  await click(/^我的资料与设置/)
  await click('我的卡片')
  await see(/消息中继也能读取/)
})

it('draws every kind of view', async () => {
  const tones = ['neutral', 'info', 'success', 'warning', 'danger'] as const
  const pair: BoardPair = {
    public: {
      data: { p: 0.4 },
      cards: [
        {
          slot: 'composer.top',
          ui: {
            type: 'column',
            children: [
              { type: 'row', children: tones.map((tone) => ({ type: 'text', text: tone, tone })) },
              { type: 'markdown', text: '**bold** text' },
              { type: 'progress', value: '{{public.p}}', label: '{{public.p | percent}}' },
              { type: 'progress', value: 1 },
            ],
          },
        },
      ],
    },
    session: empty,
  }
  const ui = live<{ boards?: BoardPair }>({ boards: pair }, (p) => (
    <Cards {...p} slot="composer.top" />
  ))
  for (const text of [...tones, 'bold text', '40%']) await see(text)
  ui.set({ boards: undefined })
  await gone('40%')
  close()
  await press('{Escape}')
})

const weights = { direct: 0, verify: 0, explore: 0 }
const mind = {
  pleasure: 62,
  affect: { valence: 0.24, arousal: 0.35, control: 0.55, relief: 0.1, disappointment: 0 },
  reasoningEffort: 'medium',
  emotion: 'satisfaction',
  lastTurn: 'delivered',
  reliability: 0.94,
  valence: 0.24,
  mood: -0.1,
  fatigue: 0.32,
  pressure: 0,
  // A real Being reports traces like this one, far narrower than a pixel on its track.
  drives: { curiosity: 0.2, achievement: 0, conservation: 0.0000073, affiliation: 0.5 },
  signals: {
    reward: 0.18,
    adaptation: 0.03,
    progress: 1,
    information: 0,
    social: 0,
    cost: 124,
    surprise: 0.04,
  },
  preferences: weights,
  tendencies: weights,
  strategy: 'direct',
  alternatives: [
    { strategy: 'direct', score: 0.21 },
    { strategy: 'verify', score: 0.04 },
  ],
}
const insight = {
  at: 1700000000000,
  state: mind,
  recent: [{ finished: 1700000000000, strategy: 'verify', outcome: 'delivered' }],
  life: { phase: 'awake', sleepHour: 3, timeZone: 'UTC', contacts: 1, rests: 1 },
  balance: { interactive: 600, maintenance: 0, pending: null },
  critic: { dailyTokens: 800, remaining: 750 },
  learned: [{ id: '1', label: '爱好', text: '夜跑', status: 'claim' }],
  dreams: [
    { id: 1, at: 1700000000000, kind: 'sleep' },
    { id: 2, at: 1700010000000, kind: 'dream' },
  ],
  links: [{ a: '爱好', b: '运动' }],
}

const native = (changes: object = {}) => ({ ...insight, ...changes }) as unknown as Insight
const update = (agent: string, session: string, seen?: Insight, cards = supplied) => [
  {
    agent,
    supplied,
    board: { data: { being: publicState({ name: 'Friday', persona: '' }, seen) }, cards },
  },
  {
    agent,
    session,
    board: { data: { being: { ...idle, ...(seen && sessionState(seen)) } }, cards: [] },
  },
]
async function being() {
  const session = crypto.randomUUID()
  personalMode()
  const history = { default: { session, preview: 'q', updatedAt: 1 } }
  http.mockResolvedValueOnce(Response.json({ ...state, history }))
  app(direct)
  await vi.waitFor(() => expect(stream.opened).toHaveBeenCalledOnce())
  http.mockResolvedValueOnce(Response.json({ messages: [] }))
  await openRow('Friday')
  await absent('button', '主页')
  for (const item of update('default', session)) stream.push(JSON.stringify(item) + '\n')
  await shown('button', '主页')
  return session
}
const last = () => JSON.parse(String(http.mock.calls.at(-1)![1]!.body))

it('draws the state, memories and dreams from the data and cards of the Being plugin', async () => {
  const session = await being()
  http.mockResolvedValueOnce(Response.json({ boards: update('default', session, native()) }))
  await click('主页')
  for (const text of [
    '满足',
    '唤醒度',
    '掌控感',
    '55%',
    '目标推理强度 · 中',
    '做梦需求 32%',
    '好奇',
  ])
    await see(text)
  await shown('img', '愉悦度 62')
  await shown('img', /已回复 核实证据$/)
  expect(last()).toEqual({ agent: 'default', session })
  await click('展开奖惩信号与策略评分')
  wheel(20_000, 'layer')
  await see('124')
  await see('0.21')
  await see('Critic 今日剩余 750 / 800 Token')
  await click('记忆')
  await see('长期记忆 · 1')
  await see('夜跑')
  await click('梦境')
  await see(/· 后台做梦$/)
  await see(/· 休息$/)
  await see('爱好 ↔ 运动')
  await see('预计休息时间 3:00 · UTC')
  // A change from the host appears while the page is open.
  const quiet = native({ dreams: [], links: [], learned: [], recent: [] })
  for (const item of update('default', session, quiet)) stream.push(JSON.stringify(item) + '\n')
  await see('暂无睡眠或做梦记录')
  await click('记忆')
  await see('暂无可见记忆')
})

it('retries a failed read and ignores one that ends after closing', async () => {
  const session = await being()
  http.mockResolvedValueOnce(Response.json({}, { status: 503 }))
  await click('主页')
  await see('读取失败，请重试。')
  await see('暂无内容')
  const busy = native({ balance: { ...insight.balance, pending: 'busy' } })
  http.mockResolvedValueOnce(Response.json({ boards: update('default', session, busy) }))
  await click('重试')
  await see('有一轮对话正在执行或等待结算。')
  for (const settle of ['resolve', 'reject'] as const) {
    const late = deferred<Response>()
    http.mockReturnValueOnce(late.promise)
    await click('刷新主页')
    await expect.element(await shown('button', '刷新主页')).toBeDisabled()
    await click('关闭')
    if (settle === 'resolve') late.resolve(Response.json({ boards: [] }))
    else late.reject(new Error())
    await late.promise.catch(() => {})
    await absent('dialog')
    http.mockResolvedValueOnce(Response.json({ boards: [] }))
    await click('主页')
  }
  // Removing the last card for this place while it is open leaves an empty page.
  const [first] = update('default', session, undefined, [])
  stream.push(JSON.stringify(first) + '\n')
  await see('暂无内容')
  await absent('button', '记忆')
})

it('lets the owner remove a supplied card and bring it back', async () => {
  await being()
  await click('卡片')
  await see('记忆 · 主页')
  await absent('button', '梦境')
  await click('移除卡片 梦境')
  await gone('梦境 · 主页')
  await see('恢复自带卡片')
  await click('梦境')
  await see('梦境 · 主页')
  await gone('恢复自带卡片')
  await click('移除卡片 梦境')
  http.mockResolvedValueOnce(Response.json({ ok: true }))
  wheel(20_000, 'layer')
  await click('保存卡片')
  await absent('dialog')
  expect(last().board.cards.map((card: { id: string }) => card.id)).toEqual(
    supplied.map(({ id }) => id).filter((id) => id !== 'being.dreams'),
  )
})

it('shows the page a contact designs, without anything about Beings', async () => {
  app(direct)
  const page: Board = {
    data: { bio: '喜欢爬山', done: 3 },
    cards: [
      { slot: 'panel', ui: { type: 'text', text: '{{public.bio}}' } },
      {
        slot: 'panel',
        ui: {
          type: 'grid',
          columns: 3,
          children: [
            { type: 'metric', label: '完成', text: '{{public.done}}' },
            { type: 'mark', label: 'dot' },
          ],
        },
      },
    ],
  }
  publish(direct, [boards({ public: page })])
  await openRow('Alice')
  await click('主页')
  await see('喜欢爬山')
  await see('完成')
  await shown('img', 'dot')
  await absent('button', '刷新主页')
  expect(http).not.toHaveBeenCalled()
  await click('关闭')
  publish(direct, [boards({})])
  await absent('button', '主页')
})
