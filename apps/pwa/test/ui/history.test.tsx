import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { approve, runAgent, type AgentEvent } from '../../src/agent'
import {
  absent,
  all,
  canvasOf,
  click,
  count,
  exposed,
  fill,
  focus,
  gone,
  holds,
  one,
  press,
  see,
  shown,
  wheel,
} from './canvas'
import {
  app,
  deferred,
  fakeDirect,
  leave,
  leavePersonalMode,
  openRow,
  personalMode,
  type FakeDirect,
} from './fixture'

vi.mock('../../src/agent', async (original) => ({
  ...(await original<typeof import('../../src/agent')>()),
  approve: vi.fn(),
  runAgent: vi.fn(),
}))

const primary = { id: 'default', name: 'Friday', persona: '', gender: '' }
const second = { ...primary, id: crypto.randomUUID(), name: 'Saturday' }
const latest = {
  session: crypto.randomUUID(),
  title: 'First topic',
  preview: 'last question',
  updatedAt: 1700000000,
}
const earlier = {
  session: crypto.randomUUID(),
  title: 'Another topic',
  preview: 'Another topic',
  updatedAt: 1600000000,
}
const text = (value: string) => [{ type: 'text', text: value }]
const turn = {
  message: latest.preview,
  createdAt: latest.updatedAt,
  thinking: false,
  parts: text('saved answer'),
  usage: { steps: 2, used: 120 },
}
const tool = {
  type: 'tool',
  name: 'fs.read',
  id: crypto.randomUUID(),
  args: { path: 'a' },
  status: 'done',
  result: 'saved result',
}
const state = {
  model: { baseURL: 'https://example.invalid', model: 'fake' },
  agents: [primary, second],
  history: { default: latest },
}
const http = vi.fn<typeof fetch>()
let direct: FakeDirect

const reply = (data: unknown, status = 200) =>
  http.mockResolvedValueOnce(Response.json(data, { status }))
function hold() {
  const response = deferred<Response>()
  http.mockReturnValueOnce(response.promise)
  return (data: unknown) => response.resolve(Response.json(data))
}
const payload = () => JSON.parse(String(http.mock.calls.at(-1)![1]!.body))
const send = async (value: string) => {
  await fill('消息', value)
  await press('{Enter}')
}
async function boot(data: unknown = state) {
  reply(data)
  app(direct)
  await shown('button', /^Friday，/)
}
async function restored(data: object = { turns: [turn] }) {
  await boot()
  reply(data)
  await openRow('Friday')
  await see('saved answer')
}
async function browse(items: object[] = [latest, earlier], before?: number) {
  reply({ items, before })
  await click('历史对话')
  await shown('dialog', '历史对话')
  await gone('正在读取历史对话…')
}
const remove = (item: { title: string }) => click('删除对话 ' + item.title)
const listed = (total: number) => count('button', /^删除对话 /, total)

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  direct = fakeDirect()
  personalMode()
  vi.stubGlobal('fetch', http)
  vi.mocked(runAgent).mockImplementation(async (_config, _session, value, emit) => {
    emit({ type: 'text', text: 'new answer ' + value })
    emit({ type: 'done', steps: 1, used: 3 })
  })
})
afterEach(() => {
  leave()
  leavePersonalMode()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('restores a saved conversation once and keeps its session for new and older turns', async () => {
  await boot()
  await shown('button', 'Friday，Being，我：last question')
  expect(http).toHaveBeenCalledOnce()
  reply({ turns: [turn], before: 27 })
  await openRow('Friday')
  await see('saved answer')
  expect(payload()).toEqual({ agent: 'default', op: 'read', session: latest.session })
  expect(http.mock.calls[1]![0]).toBe('/local/v1/history')
  expect(http.mock.calls[1]![1]).toMatchObject({
    method: 'POST',
    mode: 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + localStorage.getItem('friday.personal.v1') },
  })
  await openRow('Saturday')
  await gone('saved answer')
  await openRow('Friday')
  await see('saved answer')
  expect(http).toHaveBeenCalledTimes(2)
  await send('next')
  await see('new answer next')
  expect(vi.mocked(runAgent).mock.calls[0]![1]).toBe(latest.session)
  reply({ turns: [{ ...turn, message: 'previous question', parts: [tool] }] })
  await click('加载更早的消息')
  await click('展开fs.read，已完成')
  await see('saved result')
  expect(payload()).toEqual({ agent: 'default', op: 'read', session: latest.session, before: 27 })
  const top = (value: string) =>
    page.getByText(value, { exact: true }).element().getBoundingClientRect().top
  expect(top('saved result')).toBeLessThan(top('saved answer'))
  expect(top('saved answer')).toBeLessThan(top('new answer next'))
  await absent('button', '加载更早的消息')
  expect(approve).not.toHaveBeenCalled()
})

it('keeps a draft per session and pages through saved conversations', async () => {
  await restored()
  await fill('消息', 'draft A')
  await click('新对话')
  await holds('消息', '')
  await gone('saved answer')
  expect(http).toHaveBeenCalledTimes(2)
  await send('fresh')
  await see('new answer fresh')
  expect(vi.mocked(runAgent).mock.calls[0]![1]).not.toBe(latest.session)
  await browse([latest], 35)
  expect(payload()).toEqual({ agent: 'default', op: 'list' })
  await shown('button', latest.title)
  reply({ items: [earlier] })
  await click('更早的对话')
  await listed(2)
  expect(payload()).toEqual({ agent: 'default', op: 'list', before: 35 })
  reply({ turns: [{ ...turn, message: 'another', parts: text('old answer') }] })
  await click(earlier.title)
  await see('old answer')
  await absent('dialog')
  await holds('消息', '')
  await send('more')
  await see('new answer more')
  expect(vi.mocked(runAgent).mock.calls[1]![1]).toBe(earlier.session)
  await fill('消息', 'draft B')
  await browse()
  reply({ turns: [turn] })
  await click(latest.title)
  await see('saved answer')
  await gone('old answer')
  await holds('消息', 'draft A')
  await browse()
  await click(latest.title)
  await absent('dialog')
  expect(payload()).toEqual({ agent: 'default', op: 'list' })
  await holds('消息', 'draft A')
})

it('rejects saved approvals, retries failed reads and never offers to rerun a tool', async () => {
  await boot()
  reply({ turns: [{ ...turn, parts: [{ ...tool, status: 'approval' }] }] })
  await openRow('Friday')
  await see('无法读取历史消息。')
  await absent('textbox', '消息')
  await absent('button', '允许一次')
  const interrupted = {
    message: 'unfinished',
    createdAt: 1700000001,
    thinking: false,
    parts: [tool],
    error: 'INTERRUPTED',
  }
  reply({ turns: [interrupted], before: 18 })
  await click('重试')
  await see(/本轮对话已中断/)
  await gone('saved result')
  await click('展开fs.read，已完成')
  await see('saved result')
  await absent('button', '允许一次')
  await absent('button', '重试')
  reply({ error: 'secret' }, 500)
  await click('加载更早的消息')
  await see('无法读取历史消息。')
  await see('saved result')
  expect(exposed()).not.toContain('secret')
  reply({ turns: [turn] })
  await click('重试')
  await see('saved answer')
  expect(payload()).toEqual({ agent: 'default', op: 'read', session: latest.session, before: 18 })
  expect(runAgent).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
})

it('does not let a slow read replace a newer conversation', async () => {
  await boot()
  const finish = hold()
  await openRow('Friday')
  await see('正在读取历史消息…')
  const signal = http.mock.calls.at(-1)![1]!.signal!
  await click('新对话')
  expect(signal.aborted).toBe(true)
  await send('independent')
  finish({ turns: [turn] })
  await see('new answer independent')
  await gone('saved answer')
  await gone('无法读取历史消息。')
})

it('deletes only after confirmation and clears the open conversation only when it is the target', async () => {
  await restored()
  await fill('消息', 'pending')
  await browse()
  await remove(earlier)
  await see(/长期记忆将保留/)
  await click('取消')
  expect(payload()).toEqual({ agent: 'default', op: 'list' })
  await remove(earlier)
  reply({ error: 'BUSY' }, 409)
  await click('确认删除')
  await see(/正在生成回复/)
  reply({ ok: false })
  await click('确认删除')
  await see('删除失败，请稍后重试。')
  reply({ ok: true })
  await click('确认删除')
  await listed(1)
  expect(payload()).toEqual({ agent: 'default', op: 'delete', session: earlier.session })
  await remove(latest)
  await gone('删除失败，请稍后重试。')
  await click('取消')
  await click('关闭')
  await see('saved answer')
  await holds('消息', 'pending')
  await browse([latest])
  await remove(latest)
  reply({ ok: true })
  await click('确认删除')
  await see('暂无历史对话')
  await click('关闭')
  await gone('saved answer')
  await holds('消息', '')
  await shown('button', 'Friday，Being，已连接')
  await openRow('Saturday')
  await openRow('Friday')
  expect(payload()).toEqual({ agent: 'default', op: 'delete', session: latest.session })
  expect(runAgent).not.toHaveBeenCalled()
})

it('shows an empty history and retries a failed list for the selected Being', async () => {
  await boot()
  await openRow('Saturday')
  http.mockRejectedValueOnce(Error('private'))
  await click('历史对话')
  await see('无法读取历史对话。')
  expect(exposed()).not.toContain('private')
  reply({ items: [] })
  await click('重试')
  await see('暂无历史对话')
  expect(payload()).toEqual({ agent: second.id, op: 'list' })
  await click('关闭')
  expect(http).toHaveBeenCalledTimes(3)
})

it('keeps a storage failure visible without offering a rerun', async () => {
  await boot()
  await openRow('Saturday')
  vi.mocked(runAgent).mockImplementationOnce(async (_config, _session, _text, emit) => {
    emit({ type: 'error', code: 'HISTORY_UNAVAILABLE' })
  })
  await send('hello')
  await see(/无法保存历史消息/)
  await absent('button', '重试')
  expect(runAgent).toHaveBeenCalledOnce()
})

it.each(['answer', 'failure'])('ignores a late %s for a closed history dialog', async (kind) => {
  await boot()
  await openRow('Saturday')
  const response = deferred<Response>()
  http.mockReturnValueOnce(response.promise)
  await click('历史对话')
  await see('正在读取历史对话…')
  const signal = http.mock.calls.at(-1)![1]!.signal!
  await click('关闭')
  expect(signal.aborted).toBe(true)
  await browse([latest])
  if (kind === 'answer') response.resolve(Response.json({ items: [earlier] }))
  else response.reject(new Error())
  await response.promise.catch(() => {})
  await listed(1)
  await absent('button', earlier.title)
  await gone('无法读取历史对话。')
})

it('stays open during a deletion and removes only the matching encrypted draft', async () => {
  await restored()
  await fill('消息', 'draft A')
  const key = Object.keys(localStorage).find((name) => name.startsWith('friday.draft.v1:'))!
  await browse()
  await remove(latest)
  const finish = hold()
  const confirm = (await one('button', '确认删除')).element() as HTMLButtonElement
  confirm.click()
  confirm.click()
  await click('关闭')
  await shown('dialog', '历史对话')
  expect(http).toHaveBeenCalledTimes(4)
  expect(localStorage.getItem(key)).toBeTruthy()
  finish({ ok: true })
  await listed(1)
  expect(localStorage.getItem(key)).toBeNull()
})

it('reports a draft that cannot be removed without calling the deletion a failure', async () => {
  await boot()
  await openRow('Saturday')
  await browse([earlier])
  await remove(earlier)
  reply({ ok: true })
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => {
    throw Error('private')
  })
  await click('确认删除')
  await see('暂无历史对话')
  await expect
    .poll(() => document.getElementById('live')!.textContent)
    .toContain('无法清除本地草稿')
  expect(exposed()).not.toContain('private')
})

it('recovers from an unreadable conversation by deleting it', async () => {
  await boot()
  reply({ error: 'unavailable' }, 503)
  await openRow('Friday')
  await see('无法读取历史消息。')
  await browse([latest])
  await remove(latest)
  reply({ ok: true })
  await click('确认删除')
  await see('暂无历史对话')
  await click('关闭')
  await holds('消息', '')
  await gone('无法读取历史消息。')
})

it('keeps the reading position when older messages arrive', async () => {
  const page1 = Array.from({ length: 30 }, (_, i) => ({
    ...turn,
    createdAt: turn.createdAt + i,
    message: 'question ' + i,
    parts: text('answer ' + i),
  }))
  await boot()
  reply({ turns: page1, before: 9 })
  await openRow('Friday')
  await see('answer 29')
  wheel(-20_000)
  await see('answer 0')
  const top = () =>
    page.getByText('answer 2', { exact: true }).element().getBoundingClientRect().top
  const before = top()
  const older = page1.slice(0, 5).map((item, i) => ({
    ...item,
    createdAt: turn.createdAt - 100 + i,
    parts: text('older ' + i),
  }))
  reply({ turns: older })
  await click('加载更早的消息')
  await absent('button', '加载更早的消息')
  await expect.poll(() => Math.abs(top() - before)).toBeLessThanOrEqual(1)
  wheel(-20_000)
  await see('older 0')
})

it('leaves the reader in place while an answer grows below', async () => {
  const turns = Array.from({ length: 60 }, (_, i) => ({
    ...turn,
    createdAt: turn.createdAt + i,
    parts: text('answer ' + i),
  }))
  let emit!: (event: AgentEvent) => void
  vi.mocked(runAgent).mockImplementation((_config, _session, _text, push) => {
    emit = push
    return new Promise(() => {})
  })
  await boot()
  reply({ turns })
  await openRow('Friday')
  await see('answer 59')
  await send('go')
  await see('等待模型响应…')
  wheel(-20_000)
  await see('answer 0')
  const top = () =>
    page.getByText('answer 2', { exact: true }).element().getBoundingClientRect().top
  const before = top()
  emit({ type: 'text', text: 'first' })
  emit({ type: 'tool', id: 'a', name: 'fs.read', args: {} })
  await gone('等待模型响应…')
  expect(top()).toBe(before)
  wheel(20_000)
  await see('first')
  await shown('button', '展开fs.read，执行中')
})

it('never opens the new-chat draft while it restores, and keeps reads per Being', async () => {
  direct.draft('agent').write('new only')
  reply({ ...state, model: null })
  app(direct)
  await click('关闭')
  const finish = hold()
  const drafts = vi.spyOn(direct, 'draft')
  await openRow('Friday')
  await see('正在读取历史消息…')
  expect(drafts).not.toHaveBeenCalledWith('agent')
  await shown('button', 'Friday，Being，我：last question')
  await openRow('Saturday')
  await fill('消息', 'unrelated')
  finish({ turns: [turn] })
  await holds('消息', 'unrelated')
  await gone('saved answer')
  await openRow('Friday')
  await see('saved answer')
  await holds('消息', '')
  expect(runAgent).not.toHaveBeenCalled()
})

it('keeps a newer conversation when a deletion finishes late', async () => {
  await restored()
  await browse([latest])
  await remove(latest)
  const finish = hold()
  await click('确认删除')
  // An invitation replaces the dialog while the deletion is still running.
  location.hash = '#/add?u=test'
  await shown('dialog', '新建聊天')
  await click('关闭')
  await click('新对话')
  await send('newer chat')
  await see('new answer newer chat')
  await fill('消息', 'still here')
  finish({ ok: true })
  await expect.poll(() => http.mock.settledResults.length).toBe(http.mock.calls.length)
  await holds('消息', 'still here')
  await see('new answer newer chat')
})

it('keeps the cursor when the last item of a page is deleted', async () => {
  await boot()
  await openRow('Saturday')
  await browse([latest], 9)
  await remove(latest)
  reply({ ok: true })
  await click('确认删除')
  await shown('button', '更早的对话')
  await gone('暂无历史对话')
  reply({ items: [earlier] })
  await click('更早的对话')
  await listed(1)
  expect(payload()).toEqual({ agent: second.id, op: 'list', before: 9 })
})

it('blocks sending but not writing while older messages load', async () => {
  await restored({ turns: [turn], before: 12 })
  const finish = hold()
  await click('加载更早的消息')
  await fill('消息', 'pending prompt')
  await press('{Enter}')
  await expect.element(await one('button', '发送')).toBeDisabled()
  await expect.element(await one('button', '历史对话')).toBeDisabled()
  finish({ turns: [] })
  await expect.element(await one('button', '发送')).toBeEnabled()
  await holds('消息', 'pending prompt')
  expect(runAgent).not.toHaveBeenCalled()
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

it('shows the state, memories and dreams of a Being without writing anything', async () => {
  await restored()
  expect((await focus('消息')).maxLength).toBe(4096)
  reply(insight)
  await click('Being 状态')
  await shown('heading', '满足')
  await shown('img', '愉悦度 62')
  await shown('img', /已回复 核实证据$/)
  for (const value of ['唤醒度', '掌控感', '55%', '目标推理强度 · 中', '做梦需求 32%', '好奇'])
    await see(value)
  expect(payload()).toEqual({ agent: 'default', op: 'inspect', session: latest.session })
  await click('展开奖惩信号与策略评分')
  wheel(20_000, 'layer')
  await see('124')
  await see('Critic 今日剩余 750 / 800 Token')
  await click('记忆')
  await see('夜跑')
  await click('梦境')
  await see(/· 后台做梦$/)
  await see(/· 休息$/)
  await see('运动')
  await see('预计休息时间 3:00 · UTC')
  expect(payload().op).toBe('inspect')
  expect(canvasOf('layer').checkVisibility()).toBe(true)
})

it('handles a new Being, retries a failure and drops a read after closing', async () => {
  await boot({ ...state, history: {} })
  await openRow('Saturday')
  reply({}, 503)
  await click('Being 状态')
  await see('状态读取失败，请重试。')
  reply({
    ...insight,
    state: { ...mind, signals: { ...mind.signals, cost: null }, lastTurn: 'none', emotion: 'calm' },
    balance: { ...insight.balance, pending: 'busy' },
    dreams: [],
    links: [],
    learned: [],
    recent: [],
  })
  await click('重试')
  await shown('heading', '平静')
  await see('还没有互动')
  await see('有一轮对话正在执行或等待结算。')
  expect(payload()).toEqual({ agent: second.id, op: 'inspect' })
  await click('展开奖惩信号与策略评分')
  wheel(20_000, 'layer')
  await see('—')
  await click('记忆')
  await see('暂无可见记忆')
  await click('梦境')
  await see('暂无睡眠或做梦记录')
  const late = deferred<Response>()
  http.mockReturnValueOnce(late.promise)
  await click('刷新状态')
  await expect.element(await one('button', '刷新状态')).toBeDisabled()
  await click('关闭')
  late.reject(Error())
  await late.promise.catch(() => {})
  await absent('dialog')
  expect(all('button', '历史对话')).toHaveLength(1)
})
