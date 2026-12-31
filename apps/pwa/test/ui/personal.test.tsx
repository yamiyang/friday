import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { probe, runAgent } from '../../src/agent'
import type { PersonalState } from '../../src/personal'
import {
  absent,
  all,
  click,
  count,
  exposed,
  fill,
  fillAfter,
  focus,
  gone,
  holds,
  press,
  see,
  shown,
  type,
} from './canvas'
import {
  app,
  deferred,
  fakeDirect,
  leave,
  leavePersonalMode,
  openRow,
  personalMode,
  row,
  type FakeDirect,
} from './fixture'

vi.mock('../../src/agent', async (original) => ({
  ...(await original<typeof import('../../src/agent')>()),
  approve: vi.fn(),
  probe: vi.fn(),
  runAgent: vi.fn(),
}))

const model = { baseURL: 'http://localhost:9898/v1', model: 'chat-test' }
const friday = { id: 'default', name: 'Friday', gender: '', persona: '' }
const friend = { id: crypto.randomUUID(), name: '阿秋', gender: '女', persona: '健谈' }
const fresh: PersonalState = { model: null, agents: [friday] }
const configured: PersonalState = { model, agents: [friday, friend] }
const home = location.href
const http = vi.fn<typeof fetch>()
const run = vi.mocked(runAgent)
let direct: FakeDirect

const reply = (state: PersonalState) => http.mockResolvedValueOnce(Response.json(state))
async function boot(state: PersonalState) {
  reply(state)
  const shell = app(direct)
  await vi.waitFor(() => expect(shell.chat.value).toBeDefined())
  return shell
}
const send = async (value: string) => {
  await fill('消息', value)
  await press('{Enter}')
}
const beings = () => all('button', /，Being，/).map((el) => el.textContent!.split('，')[0])
const roster = (...names: string[]) => expect.poll(beings).toEqual(names)
async function configure(state: PersonalState) {
  await fill('Base URL', model.baseURL)
  await fill('模型名称', model.model)
  await fillAfter('Base URL', 'secret-key')
  reply(state)
  await press('{Enter}')
  await absent('dialog')
}
async function reset(state: PersonalState) {
  reply(state)
  await click('清除配置')
  await click('确认清除')
  await absent('dialog')
}
/** Runs until its signal is aborted. */
const pending: typeof runAgent = (_config, _session, _text, _emit, signal) =>
  new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('abort'))))

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  direct = fakeDirect()
  personalMode()
  vi.stubGlobal('fetch', http)
  run.mockImplementation(async (_config, _session, text, emit) => {
    emit({ type: 'text', text: 'reply ' + text })
    emit({ type: 'done', used: 10, steps: 1 })
  })
})
afterEach(() => {
  leave()
  leavePersonalMode()
  vi.unstubAllGlobals()
  history.replaceState(null, '', home)
})

it('starts with model setup and keeps separate timelines and sessions per Being', async () => {
  await boot(fresh)
  await shown('textbox', 'Base URL')
  await click('关闭')
  await openRow('Friday')
  await see('配置模型后即可与 Friday 对话。')
  await click('配置模型')
  await configure({ ...fresh, model })
  await see('已连接 Friday，发一条消息开始对话。')
  await send('primary')
  await see('reply primary')
  await click('新建聊天')
  await click('新建 Being')
  await fill('名字', friend.name)
  http.mockImplementationOnce(async (_url, init) => {
    const { op, agent } = JSON.parse(String(init!.body))
    expect(op).toBe('create')
    return Response.json({ model, agents: [friday, agent] })
  })
  await click('保存并聊天')
  await shown('heading', friend.name)
  await roster('Friday', friend.name)
  await send('secondary')
  await see('reply secondary')
  await gone('reply primary')
  await openRow('Friday')
  await see('reply primary')
  await send('tertiary')
  await see('reply tertiary')
  const [a, b, c] = run.mock.calls
  expect(a![0]).toMatchObject({ url: location.origin + '/local/default', personal: true })
  expect(b![0].url).toMatch(/\/local\/[\da-f-]{36}$/)
  expect(a![1]).not.toBe(b![1])
  expect(a![1]).toBe(c![1])
  await click(/^我的资料/)
  await click('Being 管理')
  await click('模型配置')
  await reset(fresh)
  await gone('reply primary')
  await roster('Friday')
})

it('shows an invitation before model setup and retries a failed load', async () => {
  history.replaceState(null, '', '/#/add?u=test')
  http.mockRejectedValueOnce(Error('offline'))
  app(direct)
  await see(/暂时无法读取本机设置/)
  reply(fresh)
  await click('重试')
  await shown('dialog', '新建聊天')
  await holds('邀请链接或公钥', '#/add?u=test')
})

it('can be left while local settings load', async () => {
  const load = deferred<Response>()
  http.mockReturnValueOnce(load.promise)
  app(direct)
  await see('正在读取 Being 设置…')
  leave()
  load.reject(Error('closed'))
  await load.promise.catch(() => {})
  expect(direct.start).not.toHaveBeenCalled()
})

it('offers chat without local settings', async () => {
  http.mockRejectedValueOnce(Error('offline'))
  app(direct)
  await click('仅使用聊天')
  await shown('button', row('Friday'))
})

it('adds a remote Being beside the local ones and returns after it disconnects', async () => {
  direct.draft('agent').write('private draft')
  await boot(configured)
  await openRow('Friday')
  await holds('消息', 'private draft')
  await click('Being 设置')
  await see('Being 资料')
  await click('连接远程 Being')
  vi.mocked(probe).mockResolvedValueOnce({ name: 'other', model: 'remote-model', tools: [] })
  await fillAfter('服务地址', 'f'.repeat(48))
  await press('{Enter}')
  await see('remote-model')
  await holds('消息', '')
  await absent('button', '历史对话')
  await roster('Friday', friend.name, 'other')
  await openRow('Friday')
  await holds('消息', 'private draft')
  await openRow('other')
  await click('Being 设置')
  await click('断开连接')
  await see(model.model)
  await shown('heading', 'Friday')
  await roster('Friday', friend.name)
})

it('keeps a running Being isolated and aborts it for a new conversation', async () => {
  await boot(configured)
  await openRow(friend.name)
  run.mockImplementationOnce(pending)
  await send('busy')
  await shown('button', '停止生成')
  await openRow('Friday')
  await send('normal')
  await see('reply normal')
  await openRow(friend.name)
  await click('新对话')
  await vi.waitFor(() => expect(run.mock.calls[0]![4].aborted).toBe(true))
  await gone('busy')
})

it('stops live answers when the model changes and when the page closes', async () => {
  await boot(configured)
  run.mockImplementation(pending)
  await openRow(friend.name)
  await send('before reset')
  await see('正在处理…')
  await click('Being 设置')
  await click('模型配置')
  await reset({ ...configured, model: null })
  expect(run.mock.calls[0]![4].aborted).toBe(true)
  await shown('heading', friend.name)
  await click('配置模型')
  await configure(configured)
  await send('unmount')
  await see('正在处理…')
  leave()
  expect(run.mock.calls[1]![4].aborted).toBe(true)
  expect(direct.stop).toHaveBeenCalledOnce()
})

it('keeps other conversations when a new Being is added', async () => {
  await boot(configured)
  await openRow('Friday')
  await send('stay')
  await see('reply stay')
  await click(/^我的资料/)
  await click('Being 管理')
  await click('新建 Being')
  await fill('名字', 'Echo')
  http.mockImplementationOnce(async (_url, init) =>
    Response.json({
      model,
      agents: [...configured.agents, JSON.parse(String(init!.body)).agent],
    }),
  )
  await click('保存并聊天')
  await shown('heading', 'Echo')
  await openRow('Friday')
  await see('reply stay')
})

it('uses a pairing ticket once and removes it from the address', async () => {
  const ticket = crypto.randomUUID()
  history.replaceState(null, '', '/?lang=zh#/link?ticket=' + ticket)
  await boot({ ...configured, agent: 'linked' })
  expect(http).toHaveBeenCalledOnce()
  expect(http.mock.calls[0]![1]!.headers).toMatchObject({ 'X-Friday-Link': ticket })
  expect(location.hash).toBe('')
  expect(location.search).toBe('?lang=zh')
})

it('does not invent a Being when a model is saved for an empty roster', async () => {
  await boot({ agents: [], model: null })
  await configure({ agents: [], model })
  await see('选择一个会话开始聊天')
  await roster()
  await absent('textbox', '消息')
})

it('sends an unconfigured Being to model setup and keeps its draft', async () => {
  await boot({ ...configured, model: null })
  await click('关闭')
  await openRow(friend.name)
  await send('pending')
  await shown('textbox', 'Base URL')
  expect(runAgent).not.toHaveBeenCalled()
  await configure(configured)
  await shown('heading', friend.name)
  await holds('消息', 'pending')
})

it('opens a read-only profile and never shows private memory from the server', async () => {
  const agents = configured.agents.map((agent) => ({ ...agent, memory: 'private: ' + agent.name }))
  await boot({ ...configured, agents })
  await openRow(friend.name)
  await click('Being 设置')
  await holds('名字', friend.name)
  expect((await focus('名字')).readOnly).toBe(true)
  await click('返回 Being 列表')
  await count('button', /^查看 /, 2)
  await click('关闭')
  await focus('消息')
  await type('hello')
  expect(exposed()).not.toContain('private:')
})
