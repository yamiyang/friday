import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { approve, runAgent, type AgentEvent } from '../../src/conversation/agent'
import { clock } from '../../src/lib/format'
import { sessionColors } from '../../src/lib/message-style'
import { dark } from '../../src/theme'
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
  stubFetch,
  type FakeDirect,
} from './fixture'

vi.mock('../../src/conversation/agent', async (original) => ({
  ...(await original<typeof import('../../src/conversation/agent')>()),
  approve: vi.fn(),
  runAgent: vi.fn(),
}))

const primary = { id: 'default', name: 'Friday', persona: '', gender: '', model: 'm' }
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
function pair(
  content: string,
  output: string,
  createdAt = latest.updatedAt,
  sessionId = latest.session,
) {
  const base = { sessionId, createdAt, turnId: crypto.randomUUID(), status: 'completed' }
  return [
    { ...base, id: crypto.randomUUID(), senderId: 'self', content },
    { ...base, id: crypto.randomUUID(), senderId: 'default', content: output },
  ]
}
const saved = pair(latest.preview, 'saved answer')
const state = {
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
async function restored(data: object = { messages: saved }) {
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
  stubFetch(http)
  vi.mocked(runAgent).mockImplementation(async (_config, _session, value, emit) => {
    emit({ type: 'text', text: 'new answer ' + value })
    emit({ type: 'done', steps: 1, used: 3 })
  })
})
afterEach(() => {
  leave()
  leavePersonalMode()
  dark.value = false
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([1180, 320])(
  'puts the execution entry beside the answer timestamp at %ipx',
  async (width) => {
    await page.viewport(width, 900)
    try {
      await restored()
      const entry = (await shown('button', '查看执行过程')).element().getBoundingClientRect()
      const timestamps = page.getByText(clock(saved[1]!.createdAt), { exact: true }).elements()
      const time = timestamps.at(-1)!.getBoundingClientRect()
      const answer = page
        .getByText('saved answer', { exact: true })
        .elements()
        .at(-1)!
        .getBoundingClientRect()
      expect(entry.top + entry.height / 2).toBeCloseTo(time.top + time.height / 2, 0)
      expect(entry.left).toBeGreaterThan(time.right)
      expect(entry.right - answer.right).toBeGreaterThan(0)
      expect(entry.right - answer.right).toBeLessThan(32)
      expect(entry.right).toBeLessThan(width)
      expect(entry.bottom).toBeLessThanOrEqual(answer.top)
    } finally {
      await page.viewport(1180, 1400)
    }
  },
)

it('queries only the selected trace on demand and recovers when a page is unavailable', async () => {
  await restored()
  expect(http).toHaveBeenCalledTimes(2)
  reply({}, 404)
  await click('查看执行过程')
  await see('执行记录暂不可用或已过期。')
  expect(payload()).toEqual({
    agent: 'default',
    session: latest.session,
    turnId: saved[1]!.turnId,
    after: 0,
  })
  expect(http.mock.calls.at(-1)![0]).toBe('/local/v1/trace')
  const item = { seq: 1, run: 1, at: latest.updatedAt, title: '思考过程', detail: '检查文件' }
  reply({
    items: [item, { ...item, seq: 2, title: '工具结果', failed: true }],
    next: 2,
    incomplete: true,
  })
  await click('重试')
  await see('部分记录未保存或已截断。')
  await click('展开思考过程')
  await see('检查文件')
  reply({}, 503)
  await click('下一页')
  await see('执行记录暂不可用或已过期。')
  reply({ items: [{ ...item, seq: 2, title: '完成', detail: undefined }] })
  await click('重试')
  await see('完成')
  expect(payload().after).toBe(2)
  await click('关闭')
  await absent('dialog')
  await see('saved answer')
})

it('restores a saved conversation once and keeps its session for new and older turns', async () => {
  await boot()
  await shown('button', 'Friday，last question')
  expect(http).toHaveBeenCalledOnce()
  reply({ messages: saved, before: 27 })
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
  await expect
    .poll(() =>
      page
        .getByText('saved answer', { exact: true })
        .elements()
        .filter((el) => el.getBoundingClientRect().left > 300).length,
    )
    .toBe(0)
  await openRow('Friday')
  await see('saved answer')
  expect(http).toHaveBeenCalledTimes(2)
  await send('next')
  await see('new answer next')
  expect(vi.mocked(runAgent).mock.calls[0]![1]).toBe(latest.session)
  reply({ messages: pair('previous question', 'saved result') })
  await click('加载更早的消息')
  await count('button', '查看执行过程', 3)
  await see('saved result')
  expect(payload()).toEqual({ agent: 'default', op: 'read', session: latest.session, before: 27 })
  const top = (value: string) =>
    page.getByText(value, { exact: true }).elements().at(-1)!.getBoundingClientRect().top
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
  reply({ messages: pair('another', 'old answer', earlier.updatedAt, earlier.session) })
  await click(earlier.title)
  await see('old answer')
  await absent('dialog')
  await holds('消息', '')
  await send('more')
  await see('new answer more')
  expect(vi.mocked(runAgent).mock.calls[1]![1]).toBe(earlier.session)
  await fill('消息', 'draft B')
  await browse()
  reply({ messages: saved })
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
  reply({ messages: [{ ...saved[1], status: 'approval' }] })
  await openRow('Friday')
  await see('无法读取历史消息。')
  await absent('textbox', '消息')
  await absent('button', '允许一次')
  const interrupted = pair('unfinished', '')
  reply({
    messages: [interrupted[0], { ...interrupted[1], status: 'failed', error: 'INTERRUPTED' }],
    before: 18,
  })
  await click('重试')
  await see(/回复中断/)
  await gone('saved result')
  await absent('button', '允许一次')
  await absent('button', '重试')
  reply({ error: 'secret' }, 500)
  await click('加载更早的消息')
  await see('无法读取历史消息。')
  await see('unfinished')
  expect(exposed()).not.toContain('secret')
  reply({ messages: saved })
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
  finish({ messages: saved })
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
  await shown('button', 'Friday，已连接')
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
  const page1 = Array.from({ length: 30 }, (_, i) =>
    pair('question ' + i, 'answer ' + i, latest.updatedAt + i),
  ).flat()
  await boot()
  reply({ messages: page1, before: 9 })
  await openRow('Friday')
  await see('answer 29')
  wheel(-20_000)
  await see('answer 0')
  const top = () =>
    page.getByText('answer 2', { exact: true }).element().getBoundingClientRect().top
  const before = top()
  const older = Array.from({ length: 5 }, (_, i) =>
    pair('q ' + i, 'older ' + i, latest.updatedAt - 100 + i),
  ).flat()
  reply({ messages: older })
  await click('加载更早的消息')
  await absent('button', '加载更早的消息')
  await expect.poll(() => Math.abs(top() - before)).toBeLessThanOrEqual(1)
  wheel(-20_000)
  await see('older 0')
})

it('leaves the reader in place while an answer grows below', async () => {
  const messages = Array.from({ length: 60 }, (_, i) =>
    pair('q ' + i, 'answer ' + i, latest.updatedAt + i),
  ).flat()
  let emit!: (event: AgentEvent) => void
  vi.mocked(runAgent).mockImplementation((_config, _session, _text, push) => {
    emit = push
    return new Promise(() => {})
  })
  await boot()
  reply({ messages })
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
  emit({ type: 'reasoning', text: 'not part of the message' })
  await gone('等待模型响应…')
  expect(top()).toBe(before)
  wheel(20_000)
  await see('first')
  await gone('not part of the message')
})

it('never opens the new-chat draft while it restores, and keeps reads per Being', async () => {
  direct.draft('agent').write('new only')
  reply({ ...state, agents: state.agents.map(({ model: _, ...agent }) => agent) })
  app(direct)
  await click('关闭')
  const finish = hold()
  const drafts = vi.spyOn(direct, 'draft')
  await openRow('Friday')
  await see('正在读取历史消息…')
  expect(drafts).not.toHaveBeenCalledWith('agent')
  await shown('button', 'Friday，last question')
  await openRow('Saturday')
  await fill('消息', 'unrelated')
  finish({ messages: saved })
  await holds('消息', 'unrelated')
  await gone('saved answer')
  await shown('button', 'Friday，saved answer')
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
  await restored({ messages: saved, before: 12 })
  const finish = hold()
  await click('加载更早的消息')
  await fill('消息', 'pending prompt')
  await press('{Enter}')
  await expect.element(await one('button', '历史对话')).toBeDisabled()
  finish({ messages: [] })
  await expect.element(await one('button', '历史对话')).toBeEnabled()
  await holds('消息', 'pending prompt')
  expect(runAgent).not.toHaveBeenCalled()
})

it('colors bubbles and names senders when a local conversation has several senders', async () => {
  const base = {
    sessionId: latest.session,
    createdAt: latest.updatedAt,
    turnId: crypto.randomUUID(),
    status: 'completed',
  }
  const thread = [
    { ...base, id: crypto.randomUUID(), senderId: 'self', content: 'my question' },
    { ...base, id: crypto.randomUUID(), senderId: 'default', content: 'answer default' },
    { ...base, id: crypto.randomUUID(), senderId: 'ivy', content: 'answer ivy' },
  ]
  await boot()
  reply({ messages: thread })
  await openRow('Friday')
  await see('answer default')
  await see('answer ivy')
  await see('我')
  await see('Friday')
  await see('ivy')
  const canvas = canvasOf('stage')
  const ratio = canvas.width / canvas.clientWidth
  const colorAt = (text: string) => {
    const box = page.getByText(text, { exact: true }).elements().at(-1)!.getBoundingClientRect()
    const { data } = canvas
      .getContext('2d')!
      .getImageData(
        Math.round((box.left - 6) * ratio),
        Math.round((box.top + box.height / 2) * ratio),
        1,
        1,
      )
    return '#' + [data[0], data[1], data[2]].map((v) => v!.toString(16).padStart(2, '0')).join('')
  }
  const light = sessionColors(['self', 'default', 'ivy'], 'light')
  expect(colorAt('answer default')).toBe(light.get('default')!.toLowerCase())
  expect(colorAt('answer ivy')).toBe(light.get('ivy')!.toLowerCase())
  expect(colorAt('my question')).toBe(light.get('self')!.toLowerCase())
  const night = sessionColors(['self', 'default', 'ivy'], 'dark')
  dark.value = true
  await expect.poll(() => colorAt('answer default')).toBe(night.get('default')!.toLowerCase())
  dark.value = false
})
