import { page } from 'vitest/browser'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  attachAgent,
  probe,
  runAgent,
  stopAgent,
  type AgentEvent,
} from '../../src/conversation/agent'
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
  stubFetch,
  type FakeDirect,
} from './fixture'

vi.mock('../../src/conversation/agent', async (original) => ({
  ...(await original<typeof import('../../src/conversation/agent')>()),
  approve: vi.fn(),
  attachAgent: vi.fn(),
  probe: vi.fn(),
  runAgent: vi.fn(),
  stopAgent: vi.fn(),
}))

const model = { baseURL: 'http://localhost:9898/v1', model: 'chat-test' }
const friday = { id: 'default', name: 'Friday', gender: '', persona: '' }
const friend = { id: crypto.randomUUID(), name: '阿秋', gender: '女', persona: '健谈' }
const withModel = <T extends { name: string }>(agent: T) => ({ ...agent, model: model.model })
const fresh: PersonalState = { agents: [friday] }
const onlyFriday: PersonalState = { agents: [withModel(friday)] }
const configured: PersonalState = { agents: [withModel(friday), withModel(friend)] }
const profile = { baseURL: model.baseURL, model: model.model }
const overview = { providers: [], accounts: [], profile }
const emptyOverview = { providers: [], accounts: [], profile: null }
const home = location.href
const http = vi.fn<typeof fetch>()
const run = vi.mocked(runAgent)
const attach = vi.mocked(attachAgent)
const stopRequest = vi.mocked(stopAgent)
let direct: FakeDirect

const reply = (state: unknown) => http.mockResolvedValueOnce(Response.json(state))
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
const beings = () =>
  all('button', /，/)
    .map((el) => el.textContent!.split('，')[0]!)
    .filter((name) => !name.startsWith('我的资料') && !name.startsWith('Body 权限'))
const roster = (...names: string[]) => expect.poll(beings).toEqual(names)
async function configure(state: PersonalState, current = emptyOverview) {
  http.mockResolvedValueOnce(Response.json(current))
  await click('模型')
  await shown('textbox', 'Base URL')
  await fill('Base URL', model.baseURL)
  await fill('模型名称', model.model)
  await fillAfter('Base URL', 'secret-key')
  http.mockResolvedValueOnce(Response.json({ profile }))
  http.mockResolvedValueOnce(Response.json(overview))
  reply(state)
  await press('{Enter}')
  await absent('dialog')
}
async function reset(state: PersonalState) {
  http.mockResolvedValueOnce(Response.json(overview))
  await click('模型')
  await shown('button', '清除默认模型')
  http.mockResolvedValueOnce(Response.json({ ok: true }))
  http.mockResolvedValueOnce(Response.json(emptyOverview))
  reply(state)
  await click('清除默认模型')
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
  stubFetch(http)
  stopRequest.mockResolvedValue(undefined)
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

it('starts with Being settings without a reported model and keeps separate timelines per Being', async () => {
  await boot(fresh)
  await shown('dialog', 'Being 设置')
  await click('查看 Friday')
  await shown('button', '查看订阅账号')
  await click('关闭')
  await openRow('Friday')
  await see('配置模型后即可与 Friday 对话。')
  await click('配置模型')
  await configure(onlyFriday)
  await see('已连接 Friday，发一条消息开始对话。')
  await send('primary')
  await see('reply primary')
  await click('新建聊天')
  await click('新建 Being')
  await fill('名字', friend.name)
  http.mockImplementationOnce(async (_url, init) => {
    const { op, agent } = JSON.parse(String(init!.body))
    expect(op).toBe('create')
    return Response.json({ agents: [withModel(friday), { ...agent, model: model.model }] })
  })
  await click('保存并聊天')
  await shown('heading', friend.name)
  await roster('Friday', friend.name)
  await send('secondary')
  await see('reply secondary')
  await expect
    .poll(() =>
      page
        .getByText('reply primary', { exact: true })
        .elements()
        .filter((el) => el.getBoundingClientRect().left > 300).length,
    )
    .toBe(0)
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

it('shows a remote Being without a reported model as connected', async () => {
  await boot(configured)
  await openRow('Friday')
  await click('Being 设置')
  await click('连接远程 Being')
  vi.mocked(probe).mockResolvedValueOnce({ name: 'other', tools: [] })
  await fillAfter('服务地址', 'f'.repeat(48))
  await press('{Enter}')
  await roster('Friday', friend.name, 'other')
  await openRow('other')
  await see('已连接 other，发一条消息开始对话。')
  await holds('消息', '')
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

it('stops live answers when the reported model changes and when the page closes', async () => {
  await boot(configured)
  run.mockImplementation(pending)
  await openRow(friend.name)
  await send('before reset')
  await see('正在处理…')
  await click('Being 设置')
  await reset({ agents: [friday, friend] })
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
      agents: [...configured.agents, { ...JSON.parse(String(init!.body)).agent, model: model.model }],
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
  await boot(configured)
  expect(http).toHaveBeenCalledOnce()
  expect(http.mock.calls[0]![1]!.headers).toMatchObject({ 'X-Friday-Link': ticket })
  expect(location.hash).toBe('')
  expect(location.search).toBe('?lang=zh')
})

it('does not invent a Being when a model is saved for an empty roster', async () => {
  await boot({ agents: [] })
  await shown('dialog', 'Being 设置')
  await configure({ agents: [] })
  await see('选择一个会话开始聊天')
  await roster()
  await absent('textbox', '消息')
})

it('sends an unconfigured Being to settings and keeps its draft', async () => {
  await boot({ agents: [friday, friend] })
  await click('关闭')
  await openRow(friend.name)
  await send('pending')
  await shown('dialog', 'Being 设置')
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

const saved = {
  session: crypto.randomUUID(),
  preview: 'saved question',
  updatedAt: 1700000000,
}
const running = {
  userId: crypto.randomUUID(),
  messageId: crypto.randomUUID(),
  turnId: crypto.randomUUID(),
  createdAt: 1700000100,
}
const savedBase = {
  createdAt: saved.updatedAt,
  sessionId: saved.session,
  turnId: crypto.randomUUID(),
  status: 'completed',
}
const messages = [
  { ...savedBase, id: crypto.randomUUID(), senderId: 'self', content: 'saved question' },
  { ...savedBase, id: crypto.randomUUID(), senderId: 'default', content: 'saved answer' },
  {
    ...savedBase,
    turnId: running.turnId,
    id: running.userId,
    senderId: 'self',
    content: 'still running',
  },
  {
    ...savedBase,
    turnId: running.turnId,
    id: running.messageId,
    senderId: 'default',
    status: 'running',
    content: '',
  },
]

const located = { ...configured, history: { default: saved } }
const stateWith = (data: object) => data as PersonalState

it('follows a running turn from its saved history after a reload', async () => {
  let emit!: (event: AgentEvent) => void
  let settle!: (attached: boolean) => void
  attach.mockImplementationOnce((_config, _session, push) => {
    emit = push
    return new Promise<boolean>((resolve) => {
      settle = resolve
    })
  })
  const shell = await boot(stateWith(located))
  reply({ messages, active: running })
  await openRow('Friday')
  await see('saved answer')
  await see('still running')
  await shown('button', '停止生成')
  expect(attach).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ url: location.origin + '/local/default', personal: true }),
    saved.session,
    expect.any(Function),
    expect.any(AbortSignal),
  )
  emit({ type: 'text', text: 'live answer' })
  await see('live answer')
  emit({ type: 'done', used: 5, steps: 1 })
  settle(true)
  await expect.poll(() => shell.chat.value!.conversations.threads.value.default!.busy).toBe(false)
  await gone('停止生成')
})

it('stops a followed turn on the host and ignores late events after leaving it', async () => {
  let emit!: (event: AgentEvent) => void
  let fail!: (error: Error) => void
  attach.mockImplementationOnce(
    (_config, _session, push, signal) =>
      new Promise<boolean>((_, reject) => {
        emit = push
        fail = reject
        signal.addEventListener('abort', () => reject(new Error('aborted')))
      }),
  )
  stopRequest.mockRejectedValueOnce(new Error('offline'))
  const shell = await boot(stateWith(located))
  reply({ messages, active: running })
  await openRow('Friday')
  await see('still running')
  await click('停止生成')
  await see('已停止生成')
  expect(stopRequest).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ url: location.origin + '/local/default', personal: true }),
    saved.session,
  )
  expect(attach.mock.calls[0]![3]!.aborted).toBe(true)
  await expect.poll(() => shell.chat.value!.conversations.threads.value.default!.busy).toBe(false)
  emit({ type: 'text', text: 'late answer' })
  fail(new Error('late'))
  await gone('late answer')
})

it('re-reads history when the turn ended before it could attach and reports an attach failure', async () => {
  attach.mockResolvedValueOnce(false)
  const shell = await boot(stateWith(located))
  reply({ messages, active: running })
  reply({
    messages: [
      ...messages.slice(0, -1),
      { ...messages[3], status: 'completed', content: 'finished while away' },
    ],
  })
  await openRow('Friday')
  await see('finished while away')
  await expect.poll(() => shell.chat.value!.conversations.threads.value.default!.busy).toBe(false)
  attach.mockRejectedValueOnce(Error('offline'))
  await click('新对话')
  reply({ items: [{ ...saved, title: 'saved question' }] })
  await click('历史对话')
  await shown('dialog', '历史对话')
  reply({ messages, active: running })
  await click('saved question')
  await see('saved answer')
  await see('still running')
  await see('连接中断，请检查 Being')
})

it('drops a followed turn and its late events when a new conversation resets it', async () => {
  let emit!: (event: AgentEvent) => void
  let fail!: (error: Error) => void
  attach.mockImplementationOnce((_config, _session, push) => {
    emit = push
    return new Promise<boolean>((_, reject) => {
      fail = reject
    })
  })
  const shell = await boot(stateWith(located))
  reply({ messages, active: running })
  await openRow('Friday')
  await see('still running')
  await click('新对话')
  expect(stopRequest).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ url: location.origin + '/local/default', personal: true }),
    saved.session,
  )
  await gone('still running')
  emit({ type: 'text', text: 'late answer' })
  fail(new Error('late'))
  await gone('late answer')
  expect(shell.chat.value!.conversations.threads.value.default!.busy).toBe(false)
})

it('discards a followed turn that resolves after its conversation was reset', async () => {
  let settle!: (attached: boolean) => void
  attach.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        settle = resolve
      }),
  )
  const shell = await boot(stateWith(located))
  reply({ messages, active: running })
  await openRow('Friday')
  await see('still running')
  await click('新对话')
  await gone('still running')
  settle(true)
  await expect.poll(() => attach.mock.calls[0]![3]!.aborted).toBe(true)
  await gone('saved answer')
  expect(shell.chat.value!.conversations.threads.value.default!.busy).toBe(false)
})

it('shows saved turns without following a running turn when no model is reported', async () => {
  const shell = await boot(stateWith({ agents: [friday, friend], history: { default: saved } }))
  await click('关闭')
  reply({ messages, active: running })
  await openRow('Friday')
  await see('saved answer')
  await gone('still running')
  expect(attach).not.toHaveBeenCalled()
  expect(shell.chat.value!.conversations.threads.value.default!.busy).toBe(false)
})
