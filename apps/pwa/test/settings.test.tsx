// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PersonalSettings } from '../src/PersonalSettings'
import {
  resetModel,
  inheritModel,
  saveAgent,
  saveModel,
  type AgentProfile,
  type PersonalState,
} from '../src/personal'
import { avatarUrl } from '../src/components/Avatar'

vi.mock('../src/personal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/personal')>()),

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
  expect(document.activeElement).toBe(tab('Being 管理'))
  expect(screen.getByRole('tabpanel').textContent).toContain('新建 Being')
  fireEvent.keyDown(tab('Being 管理'), { key: 'Tab' })
  expect(tab('Being 管理').getAttribute('aria-selected')).toBe('true')
  fireEvent.keyDown(tab('Being 管理'), { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(tab('模型配置'))
  click('连接远程 Being')
  expect(onRemote).toHaveBeenCalledOnce()
  expect(onChange).not.toHaveBeenCalled()
})

it('creates an Agent with a stable preview, trims fields and opens their conversation', async () => {
  open('agents', configured)
  click('新建 Being')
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
  click('返回 Being 列表')
  expect(screen.getByText(/还没有 Being/)).toBeTruthy()
  expect(screen.queryByRole('listitem')).toBeNull()
  expect(document.body.textContent).not.toMatch(/好友|默认|内置|\bAI\b/)
  click('新建 Being')
  expect(screen.queryByRole('button', { name: '删除 Being' })).toBeNull()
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

it('shows only native profile data and refuses duplicate names', () => {
  open('agents', configured, 'missing')
  click('查看 Mia')
  expect(field('agent-name').readOnly).toBe(true)
  expect(field('agent-persona').value).toBe(agent.persona)
  expect(screen.queryByTestId('save-agent')).toBeNull()
  expect(document.body.textContent).not.toMatch(/MCP|Skills|自动记忆|本机工具/)
  click('返回 Being 列表')
  click('新建 Being')
  edit('agent-name', ' Mia ')
  fireEvent.click(field('save-agent'))
  expect(screen.getByRole('alert').textContent).toContain('已存在')
  expect(saveAgent).not.toHaveBeenCalled()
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
  expect(screen.getByText('正在使用本机 Friday 的模型配置')).toBeTruthy()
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
  expect(screen.getByText(/不会修改本机 Friday 的配置/).textContent).toContain('Chat')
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
    click('使用本机 Friday 配置')
    await waitFor(() => expect(onChange).toHaveBeenCalledExactlyOnceWith(linked))
    expect(inheritModel).toHaveBeenCalledOnce()
    expect(saveModel).not.toHaveBeenCalled()
  },
)
