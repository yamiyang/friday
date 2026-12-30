// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PersonalSettings } from '../src/PersonalSettings'
import {
  resetModel,
  inheritModel,
  saveAgent,
  deleteAgent,
  saveModel,
  type AgentProfile,
  type PersonalState,
} from '../src/personal'
import { avatarUrl } from '../src/components/Avatar'

vi.mock('../src/personal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/personal')>()),
  deleteAgent: vi.fn(),
  saveModel: vi.fn(),
  saveAgent: vi.fn(),
  resetModel: vi.fn(),
  inheritModel: vi.fn(),
}))

const model = { baseURL: 'https://models.example/v1', model: 'example-model' }
const agent: AgentProfile = {
  id: crypto.randomUUID(),
  name: 'Mia',
  gender: '女',
  persona: 'Talk about literature',
}
const second: AgentProfile = { id: crypto.randomUUID(), name: 'June', gender: '', persona: '' }
const configured = { model, agents: [agent, second] }
const blank: PersonalState = { model: null, agents: [] }
const onChange = vi.fn(),
  onRemote = vi.fn()
function open(
  initial: 'model' | 'agents' | 'new' = 'model',
  state: PersonalState = blank,
  agentId?: string,
) {
  return render(
    <PersonalSettings
      state={state}
      initial={initial}
      agentId={agentId}
      onChange={onChange}
      onRemote={onRemote}
    />,
  )
}
const field = (id: string) => screen.getByTestId(id) as HTMLInputElement
const edit = (id: string, value: string) => fireEvent.change(field(id), { target: { value } })
const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))
const tab = (name: string) => screen.getByRole('tab', { name })
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(saveModel).mockResolvedValue(configured)
  vi.mocked(saveAgent).mockImplementation(async (op, profile) => ({
    model,
    agents:
      op === 'create'
        ? [...configured.agents, profile]
        : configured.agents.map((item) => (item.id === profile.id ? profile : item)),
  }))
  vi.mocked(resetModel).mockResolvedValue({ ...configured, model: null })
})
afterEach(cleanup)

it('activates a model from the keyboard without echoing or persisting its password', async () => {
  open()
  const key = field('model-key')
  expect(screen.getByLabelText('Base URL')).toBe(field('base-url'))
  expect(screen.getByLabelText('API Key')).toBe(key)
  expect(screen.getByLabelText('模型名称')).toBe(field('model-name'))
  expect(key.type).toBe('password')
  expect(key.autocomplete).toBe('off')
  edit('base-url', model.baseURL)
  edit('model-key', ' private-fixture ')
  edit('model-name', ' ' + model.model + ' ')
  expect(document.body.innerHTML).not.toContain('private-fixture')
  fireEvent.submit(field('save-model').closest('form')!)
  await waitFor(() => expect(onChange).toHaveBeenCalledExactlyOnceWith(configured))
  expect(saveModel).toHaveBeenCalledExactlyOnceWith({ ...model, apiKey: 'private-fixture' })
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})

it.each([
  'not a URL',
  'http://models.example/v1',
  'ftp://localhost',
  'https://user:pass@example.com',
  'https://models.example/path?secret=1',
  'https://models.example/#fragment',
])('rejects unsafe model endpoint %s', (baseURL) => {
  open()
  edit('base-url', baseURL)
  edit('model-key', 'secret')
  edit('model-name', 'model')
  click('保存并启用')
  expect(screen.getByRole('alert').textContent).toContain('Base URL')
  expect(saveModel).not.toHaveBeenCalled()
})

it('reuses an existing API key only at the exact same endpoint', async () => {
  open('model', configured)
  expect(field('base-url').value).toBe(model.baseURL)
  expect(field('model-key').value).toBe('')
  expect(field('model-key').required).toBe(false)
  edit('model-name', 'updated')
  click('保存并启用')
  await waitFor(() => expect(onChange).toHaveBeenCalled())
  expect(saveModel).toHaveBeenCalledExactlyOnceWith({ baseURL: model.baseURL, model: 'updated' })
})

it('discards a typed secret when the destination changes, validates text and allows loopback HTTP', async () => {
  open('model', configured)
  edit('model-key', 'for-the-original-url')
  edit('base-url', 'http://localhost:7788/v1')
  expect(field('model-key').required).toBe(true)
  expect(field('model-key').value).toBe('')
  click('保存并启用')
  expect(screen.getByRole('alert').textContent).toContain('API Key')
  edit('model-key', 'bad key')
  click('保存并启用')
  expect(screen.getByRole('alert').textContent).toContain('API Key')
  edit('model-key', 'valid')
  edit('model-name', '   ')
  click('保存并启用')
  expect(screen.getByRole('alert').textContent).toContain('模型名称')
  expect(saveModel).not.toHaveBeenCalled()
  edit('model-name', 'local')
  click('保存并启用')
  await waitFor(() => expect(onChange).toHaveBeenCalled())
  expect(saveModel).toHaveBeenCalledExactlyOnceWith({
    baseURL: 'http://localhost:7788/v1',
    model: 'local',
    apiKey: 'valid',
  })
})

it('prevents duplicate saves and keeps transport errors private', async () => {
  let fail!: (error: Error) => void
  vi.mocked(saveModel).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject
      }),
  )
  open('model', configured)
  const form = field('save-model').closest('form')!
  fireEvent.submit(form)
  fireEvent.submit(form)
  expect(saveModel).toHaveBeenCalledOnce()
  expect(field('save-model').disabled).toBe(true)
  await act(async () => fail(Error('credential material')))
  expect(screen.getByRole('alert').textContent).not.toContain('credential material')
  expect(onChange).not.toHaveBeenCalled()
  click('保存并启用')
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce())
})

it('requires explicit confirmation before removing credentials', async () => {
  open('model', configured)
  click('清除配置')
  click('取消')
  expect(resetModel).not.toHaveBeenCalled()
  click('清除配置')
  click('确认清除')
  await waitFor(() =>
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...configured, model: null }),
  )
  expect(resetModel).toHaveBeenCalledOnce()
  expect(saveModel).not.toHaveBeenCalled()
})

it('switches tabs by keyboard and offers a separate remote Agent connection', () => {
  open()
  expect(tab('模型配置').getAttribute('aria-selected')).toBe('true')
  fireEvent.keyDown(tab('模型配置'), { key: 'ArrowRight' })
  expect(document.activeElement).toBe(tab('Agent 管理'))
  expect(screen.getByRole('tabpanel').textContent).toContain('新建 Agent')
  fireEvent.keyDown(tab('Agent 管理'), { key: 'Tab' })
  expect(tab('Agent 管理').getAttribute('aria-selected')).toBe('true')
  fireEvent.keyDown(tab('Agent 管理'), { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(tab('模型配置'))
  click('连接远程 Agent')
  expect(onRemote).toHaveBeenCalledOnce()
  expect(onChange).not.toHaveBeenCalled()
})

it('creates an Agent with a stable preview, trims fields and opens their conversation', async () => {
  open('agents', configured)
  click('新建 Agent')
  expect(field('agent-name').maxLength).toBe(40)
  expect(field('agent-gender').maxLength).toBe(20)
  expect(field('agent-persona').maxLength).toBe(2000)
  const src = document.querySelector('img')!.getAttribute('src')
  edit('agent-name', '   ')
  fireEvent.click(field('save-agent'))
  expect(screen.getByRole('alert').textContent).toContain('名字')
  expect(saveAgent).not.toHaveBeenCalled()
  edit('agent-name', ' 小雨 ')
  edit('agent-gender', ' 女 ')
  edit('agent-persona', ' 喜欢读诗\n热爱写作 ')
  fireEvent.click(field('save-agent'))
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce())
  const [op, added] = vi.mocked(saveAgent).mock.calls[0]!
  expect(op).toBe('create')
  expect(added.id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
  expect(src).toBe(avatarUrl(added.id))
  expect(added).toEqual({ id: added.id, name: '小雨', gender: '女', persona: '喜欢读诗\n热爱写作' })
  expect(onChange).toHaveBeenCalledWith({ model, agents: [agent, second, added] }, added.id)
  expect(configured.agents).toHaveLength(2)
})

it('accepts just a name on direct creation and offers a way back to an empty list', async () => {
  open('new')
  click('返回 Agent 列表')
  expect(screen.getByText(/还没有 Agent/)).toBeTruthy()
  expect(screen.queryByRole('listitem')).toBeNull()
  expect(document.body.textContent).not.toMatch(/好友|默认|内置|\bAI\b/)
  click('新建 Agent')
  expect(screen.queryByRole('button', { name: '删除 Agent' })).toBeNull()
  edit('agent-name', 'Solo')
  fireEvent.click(field('save-agent'))
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce())
  expect(saveAgent).toHaveBeenCalledExactlyOnceWith('create', {
    id: expect.any(String),
    name: 'Solo',
    persona: '',
    gender: '',
  })
})

it('updates the requested Agent by id and leaves every other Agent untouched', async () => {
  open('agents', configured, agent.id)
  expect(screen.getByText('编辑 Agent')).toBeTruthy()
  expect(field('agent-name').value).toBe(agent.name)
  expect(field('agent-gender').value).toBe(agent.gender)
  expect(field('agent-persona').value).toBe(agent.persona)
  edit('agent-name', 'Nova')
  fireEvent.click(field('save-agent'))
  const agents = [{ ...agent, name: 'Nova' }, second]
  await waitFor(() => expect(onChange).toHaveBeenCalledExactlyOnceWith({ model, agents }, agent.id))
  expect(saveAgent).toHaveBeenCalledExactlyOnceWith('update', agents[0])
})

it('falls back to the list for missing Agents and confirms deletion', async () => {
  vi.mocked(deleteAgent).mockResolvedValue({ model, agents: [second] })
  open('agents', configured, 'unknown')
  click('编辑 Mia')
  edit('agent-name', 'Changed')
  click('删除 Agent')
  expect(screen.getByText(/删除.*Mia/).textContent).toContain('工作区文件将保留')
  click('取消')
  expect(deleteAgent).not.toHaveBeenCalled()
  click('删除 Agent')
  click('确认删除')
  await waitFor(() =>
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ model, agents: [second] }, agent.id),
  )
  expect(deleteAgent).toHaveBeenCalledExactlyOnceWith(agent.id)
  expect(saveAgent).not.toHaveBeenCalled()
})

const friday = { id: 'default', name: 'Friday', gender: '', persona: '' }
it('lets the owner remove Friday even when it is the last Agent', async () => {
  vi.mocked(deleteAgent).mockResolvedValue({ model, agents: [] })
  open('agents', { model, agents: [friday] })
  expect(screen.getByText('1 / 21 个 Agent')).toBeTruthy()
  click('编辑 Friday')
  expect(screen.getByText('编辑 Agent')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/好友|默认|内置|\bAI\b/)
  click('删除 Agent')
  expect(screen.getByText(/删除.*Friday/)).toBeTruthy()
  click('确认删除')
  await waitFor(() =>
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ model, agents: [] }, friday.id),
  )
  expect(deleteAgent).toHaveBeenCalledExactlyOnceWith(friday.id)
  expect(saveAgent).not.toHaveBeenCalled()
})

it('keeps editing available at the limit and rejects direct creation', () => {
  const full = {
    model,
    agents: Array.from({ length: 21 }, (_, i) => ({
      ...agent,
      id: crypto.randomUUID(),
      name: 'Agent ' + i,
    })),
  }
  open('new', full)
  expect(button('新建 Agent').hasAttribute('disabled')).toBe(true)
  expect(screen.queryByTestId('agent-name')).toBeNull()
  click('编辑 Agent 20')
  expect(field('agent-name').value).toBe('Agent 20')
})

it('counts Friday towards the same 21 Agent limit', () => {
  open('new', {
    model,
    agents: [friday, ...Array.from({ length: 19 }, () => ({ ...agent, id: crypto.randomUUID() }))],
  })
  expect(field('agent-name').value).toBe('')
})

it.each([
  ['agent-gender', 21],
  ['agent-persona', 2001],
] as const)(
  'rechecks %s limits on submit even if a pasted value bypassed maxlength',
  (id, size) => {
    open('new')
    edit('agent-name', 'Mia')
    edit(id, 'x'.repeat(size))
    fireEvent.click(field('save-agent'))
    expect(screen.getByRole('alert').textContent).toContain('2000')
    expect(saveAgent).not.toHaveBeenCalled()
  },
)

it('uses a POST form and caps provider inputs at the private settings service bounds', () => {
  open()
  expect(field('model-key').form?.method).toBe('post')
  expect(field('base-url').maxLength).toBe(2048)
  expect(field('model-key').maxLength).toBe(8192)
  expect(field('model-name').maxLength).toBe(256)
})

const linked: PersonalState = { ...configured, agent: 'linked' }
it('shows read-only local Agent details without a key field or save action', () => {
  open('model', linked)
  expect(screen.getByText('正在使用本机 Friday Agent 的模型配置')).toBeTruthy()
  expect(field('base-url').readOnly).toBe(true)
  expect(field('model-name').readOnly).toBe(true)
  expect(field('base-url').value).toBe(model.baseURL)
  expect(field('model-name').value).toBe(model.model)
  expect(screen.queryByTestId('model-key')).toBeNull()
  expect(screen.queryByTestId('save-model')).toBeNull()
  expect(saveModel).not.toHaveBeenCalled()
})

it('requires a separate key to override even the same Agent endpoint, with a reversible edit', async () => {
  open('model', linked)
  click('手动配置')
  edit('base-url', 'https://new.example/v1')
  edit('model-name', 'temporary')
  edit('model-key', 'temporary-secret')
  click('取消手动配置')
  expect(field('base-url').value).toBe(model.baseURL)
  expect(field('model-name').value).toBe(model.model)
  expect(saveModel).not.toHaveBeenCalled()
  click('手动配置')
  expect(field('model-key').value).toBe('')
  expect(field('model-key').required).toBe(true)
  edit('model-name', 'override')
  click('保存并启用')
  expect(screen.getByRole('alert').textContent).toContain('API Key')
  expect(saveModel).not.toHaveBeenCalled()
  edit('model-key', 'chat-only-key')
  click('保存并启用')
  await waitFor(() => expect(onChange).toHaveBeenCalledExactlyOnceWith(configured))
  expect(saveModel).toHaveBeenCalledExactlyOnceWith({
    ...model,
    model: 'override',
    apiKey: 'chat-only-key',
  })
})

it('disconnects Chat only after confirmation and makes the scope of reset explicit', async () => {
  const disconnected: PersonalState = { ...blank, agent: 'available' }
  vi.mocked(resetModel).mockResolvedValue(disconnected)
  open('model', linked)
  click('清除配置')
  expect(screen.getByText(/不会修改本机 Friday Agent 的配置/).textContent).toContain('Chat')
  click('确认清除')
  await waitFor(() => expect(onChange).toHaveBeenCalledExactlyOnceWith(disconnected))
  expect(resetModel).toHaveBeenCalledOnce()
  expect(saveModel).not.toHaveBeenCalled()
})

it.each([blank, configured])(
  'reconnects an available Agent without submitting manual fields %#',
  async (state) => {
    vi.mocked(inheritModel).mockResolvedValue(linked)
    open('model', { ...state, agent: 'available' })
    edit('model-key', 'unused-key')
    click('使用本机 Friday Agent 配置')
    await waitFor(() => expect(onChange).toHaveBeenCalledExactlyOnceWith(linked))
    expect(inheritModel).toHaveBeenCalledOnce()
    expect(saveModel).not.toHaveBeenCalled()
  },
)

const catalog = {
  skills: [
    { id: 'write', name: '写作助手' },
    { id: 'research', name: '文献检索' },
  ],
  mcp: [
    { id: 'papers', name: '论文库' },
    { id: 'notes', name: '便签' },
  ],
}
const primary = {
  id: 'default' as const,
  name: '暖阳',
  gender: '',
  persona: '旅行作家',
  memory: 'Private memory',
  skills: ['write'],
  mcp: ['papers'],
}
const profiles = { model, agents: [primary, agent, second], catalog }
const choice = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement
it('offers the same private memory and capability controls for the default and additional profiles', async () => {
  open('agents', profiles)
  expect(document.body.textContent).not.toContain(primary.memory)
  click('编辑 暖阳')
  expect(button('删除 Agent')).toBeTruthy()
  expect(field('agent-memory').value).toBe(primary.memory)
  expect(field('agent-memory').maxLength).toBe(4000)
  expect(choice('写作助手').checked).toBe(true)
  expect(choice('文献检索').checked).toBe(false)
  expect(choice('论文库').checked).toBe(true)
  expect(choice('便签').checked).toBe(false)
  expect(screen.getByText(/MCP.*确认/)).toBeTruthy()
  edit('agent-name', '冬日')
  edit('agent-gender', '女')
  edit('agent-persona', '写作者')
  edit('agent-memory', '  喜欢下雪  ')
  fireEvent.click(choice('写作助手'))
  fireEvent.click(choice('文献检索'))
  fireEvent.click(choice('论文库'))
  fireEvent.click(choice('便签'))
  const next = {
    ...primary,
    name: '冬日',
    gender: '女',
    persona: '写作者',
    memory: '喜欢下雪',
    skills: ['research'],
    mcp: ['notes'],
  }
  const updated = { ...profiles, agents: [next, agent, second] }
  vi.mocked(saveAgent).mockResolvedValue(updated)
  click('保存并聊天')
  await waitFor(() => expect(onChange).toHaveBeenCalledExactlyOnceWith(updated, 'default'))
  expect(saveAgent).toHaveBeenCalledExactlyOnceWith('update', next)
  expect(deleteAgent).not.toHaveBeenCalled()
})

it('preserves the original Friday avatar, enforces memory bounds and needs no catalog', () => {
  open('agents', { model, agents: [friday] }, 'default')
  expect(field('agent-name').value).toBe('Friday')
  expect(field('agent-memory').value).toBe('')
  expect(document.querySelector('img')!.getAttribute('src')).toBe(avatarUrl('friday-agent'))
  expect(screen.queryByRole('checkbox')).toBeNull()
  edit('agent-memory', 'A'.repeat(4001))
  click('保存并聊天')
  expect(screen.getByRole('alert').textContent).toContain('4000')
  expect(saveAgent).not.toHaveBeenCalled()
})

it('starts new profiles without grants or copied memories, then saves only checked IDs', async () => {
  open('new', profiles)
  expect(field('agent-memory').value).toBe('')
  for (const item of screen.getAllByRole('checkbox'))
    expect((item as HTMLInputElement).checked).toBe(false)
  edit('agent-name', '独立角色')
  edit('agent-memory', '  本角色的记忆  ')
  fireEvent.click(choice('便签'))
  fireEvent.click(choice('写作助手'))
  click('保存并聊天')
  await waitFor(() => expect(saveAgent).toHaveBeenCalledOnce())
  expect(saveAgent).toHaveBeenCalledWith('create', {
    id: expect.any(String),
    name: '独立角色',
    gender: '',
    persona: '',
    memory: '本角色的记忆',
    skills: ['write'],
    mcp: ['notes'],
  })
  expect(deleteAgent).not.toHaveBeenCalled()
})

it('keeps other profiles intact when clearing memory and unavailable permissions on one agent', async () => {
  const edited = { ...agent, skills: ['write', 'retired'], mcp: ['notes'], memory: 'a note' }
  open('agents', { ...profiles, agents: [edited, second] }, edited.id)
  edit('agent-memory', '')
  fireEvent.click(choice('便签'))
  click('保存并聊天')
  await waitFor(() =>
    expect(saveAgent).toHaveBeenCalledWith('update', {
      ...edited,
      memory: '',
      skills: ['write'],
      mcp: [],
    }),
  )
  expect(deleteAgent).not.toHaveBeenCalled()
})

it.each([
  [{ exec: true, trust: false }, /独立工作区/, /本机终端/, /敏感操作需要确认/],
  [
    { exec: false, trust: true, workspace: '/projects/shared' },
    /共享工作区.*\/projects\/shared/,
    /终端已关闭/,
    /完全信任/,
  ],
] as const)(
  'explains paired host permissions in the same editor %#',
  (local, workspace, terminal, trust) => {
    open('agents', { ...profiles, local }, 'default')
    expect(screen.getByText(workspace)).toBeTruthy()
    expect(screen.getByText(terminal)).toBeTruthy()
    expect(screen.getByText(trust)).toBeTruthy()
  },
)
