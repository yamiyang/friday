import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeleteBeingError, deleteBeing, loadPersonal, request, saveAgent, type AgentProfile, type PersonalState } from '../../src/personal'
import { PersonalSettings } from '../../src/PersonalSettings'
import {
  absent,
  click,
  close,
  editor,
  exposed,
  fill,
  focus,
  holds,
  mount,
  one,
  press,
  see,
  shown,
} from './canvas'

vi.mock('../../src/personal', async (original) => ({
  ...(await original<typeof import('../../src/personal')>()),
  saveAgent: vi.fn(),
  deleteBeing: vi.fn(),
  loadPersonal: vi.fn(),
  request: vi.fn(),
}))
vi.mock('../../src/settings/plugins', async () => {
  const { modelPlugin } = await import('../../src/settings/plugins/model')
  return { settingsPlugins: [modelPlugin, { id: 'empty', label: '空' }] }
})

const agent: AgentProfile = {
  id: crypto.randomUUID(),
  name: 'Mia',
  gender: '女',
  persona: 'Talk about literature',
}
const second: AgentProfile = { id: crypto.randomUUID(), name: 'June', gender: '', persona: '' }
const configured: PersonalState = { agents: [agent, second] }
const blank: PersonalState = { agents: [] }
const onChange = vi.fn()
const onRemote = vi.fn()
function open(initial: string = 'agents', state: PersonalState = blank, agentId?: string) {
  mount(
    <PersonalSettings
      state={state}
      initial={initial}
      agentId={agentId}
      onChange={onChange}
      onRemote={onRemote}
    />,
  )
}
const changed = () => vi.waitFor(() => expect(onChange).toHaveBeenCalledOnce())

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  vi.mocked(saveAgent).mockImplementation(async (_op, profile) => ({
    agents: [...configured.agents, profile],
  }))
  vi.mocked(request).mockResolvedValue({ providers: [], accounts: [], profile: null })
  vi.mocked(deleteBeing).mockResolvedValue({ ok: true })
  vi.mocked(loadPersonal).mockResolvedValue(configured)
})
afterEach(() => {
  close()
  vi.unstubAllGlobals()
})

it('switches to a plugin screen by keyboard and offers a remote connection', async () => {
  open('agents', configured)
  await shown('button', 'Being 管理')
  const tab = (await one('button', '模型')).element()
  tab.focus()
  await press('{Enter}')
  await shown('textbox', 'Base URL')
  expect(request).toHaveBeenCalledWith('plugins/model', { op: 'overview' })
  await click('连接远程 Being')
  expect(onRemote).toHaveBeenCalledOnce()
  await click('Being 管理')
  await see('2 个 Being')
  expect(onChange).not.toHaveBeenCalled()
})

it('opens a plugin screen directly by its id', async () => {
  open('model', configured)
  await shown('textbox', 'Base URL')
  expect(request).toHaveBeenCalledWith('plugins/model', { op: 'overview' })
})

it('creates a Being with trimmed fields and opens its conversation', async () => {
  open('agents', configured)
  await click('新建 Being')
  expect((await focus('名字')).maxLength).toBe(40)
  expect((await focus('性别')).maxLength).toBe(20)
  expect((await focus('角色设定')).maxLength).toBe(2000)
  await fill('名字', '   ')
  await click('保存并聊天')
  await see(/填写 Being 的名字/)
  expect(saveAgent).not.toHaveBeenCalled()
  await fill('名字', ' 小雨 ')
  await fill('性别', ' 女 ')
  await fill('角色设定', ' 喜欢读诗\n热爱写作 ')
  await see('11 / 2000')
  await click('保存并聊天')
  await changed()
  const [op, added] = vi.mocked(saveAgent).mock.calls[0]!
  expect(op).toBe('create')
  expect(added).toEqual({
    id: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/),
    name: '小雨',
    gender: '女',
    persona: '喜欢读诗\n热爱写作',
  })
  expect(onChange).toHaveBeenCalledWith({ agents: [agent, second, added] }, added.id)
  expect(configured.agents).toHaveLength(2)
})

it('needs only a name and leads back to an empty list', async () => {
  open('new')
  await click('返回 Being 列表')
  await see('还没有 Being')
  await see('0 个 Being')
  await click('新建 Being')
  await fill('名字', 'Solo')
  await click('保存并聊天')
  await changed()
  expect(saveAgent).toHaveBeenCalledExactlyOnceWith('create', {
    id: expect.any(String),
    name: 'Solo',
    persona: '',
    gender: '',
  })
})

it('shows saved profiles read-only, renders plugin sections and refuses duplicate names', async () => {
  open('agents', configured, 'missing')
  await see('2 个 Being')
  await click('查看 Mia')
  expect((await focus('名字')).readOnly).toBe(true)
  await holds('角色设定', agent.persona)
  await absent('button', '保存并聊天')
  await shown('button', '查看订阅账号')
  expect(request).not.toHaveBeenCalled()
  await click('返回 Being 列表')
  await click('新建 Being')
  await fill('名字', ' Mia ')
  await click('保存并聊天')
  await see(/同名 Being 已存在/)
  expect(saveAgent).not.toHaveBeenCalled()
})

it('opens the chosen profile first', async () => {
  open('agents', configured, second.id)
  await see('Being 资料')
  await holds('名字', second.name)
})

it.each([
  ['名字', 41, /最多 40 个字符/],
  ['性别', 21, /最多 2000 个字符/],
  ['角色设定', 2001, /最多 2000 个字符/],
] as const)('checks the length of %s again on submit', async (label, size, notice) => {
  open('new')
  if (label !== '名字') await fill('名字', 'Mia')
  const field = await focus(label)
  // Assign synchronously like an extension. A repaint can restore maxlength between browser actions.
  field.value = 'x'.repeat(size)
  field.dispatchEvent(new InputEvent('input', { bubbles: true }))
  expect(field.value).toHaveLength(size)
  await click('保存并聊天')
  await see(notice)
  expect(saveAgent).not.toHaveBeenCalled()
})

it('forwards a plugin section change from a saved Being', async () => {
  const provider = {
    id: 'chatgpt',
    label: 'ChatGPT',
    title: 'ChatGPT 订阅',
    description: '订阅账号',
    origin: 'https://auth.openai.com',
  }
  const account = { provider: 'chatgpt', id: 'one', label: 'Mock' }
  let selection: unknown = null
  vi.mocked(request).mockImplementation(async (path, body) => {
    expect(path).toBe('plugins/model')
    const op = (body as { op: string }).op
    if (op === 'agent') return { providers: [provider], accounts: [account], selection }
    if (op === 'models') return { models: ['m'] }
    if (op === 'select') {
      selection = { provider: 'chatgpt', account: 'one', model: 'm' }
      return { ok: true }
    }
    throw Error('unexpected')
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(configured)),
  )
  open('agents', configured, agent.id)
  await click('查看订阅账号')
  await click('Mock')
  await click('m')
  await changed()
  expect(onChange).toHaveBeenCalledWith(configured)
})

it('keeps an error from a failed Being save visible without exposing internals', async () => {
  vi.mocked(saveAgent).mockRejectedValueOnce(Error('credential material'))
  open('new')
  await fill('名字', 'Solo')
  await click('保存并聊天')
  await see(/保存失败/)
  expect(exposed()).not.toContain('credential material')
  expect(editor).toBeDefined()
})


it('confirms deleting a Being, then refreshes and switches to the remaining one', async () => {
  const updated: PersonalState = { agents: [second] }
  vi.mocked(loadPersonal).mockResolvedValueOnce(updated)
  open('agents', configured, agent.id)
  await click('删除 Being')
  await see(/确定永久删除「Mia」/)
  await see(/不可恢复/)
  await see(/群聊和其他 Being 不受影响/)
  await click('取消')
  expect(deleteBeing).not.toHaveBeenCalled()
  await click('删除 Being')
  await click('确认删除')
  await changed()
  expect(deleteBeing).toHaveBeenCalledExactlyOnceWith(agent.id)
  expect(loadPersonal).toHaveBeenCalledOnce()
  expect(onChange).toHaveBeenCalledWith(updated, agent.id)
})

it('disables deleting the last Being and shows explicit delete errors', async () => {
  open('agents', { agents: [agent] }, agent.id)
  const last = (await shown('button', '删除 Being')).element() as HTMLButtonElement
  expect(last.disabled).toBe(true)
  await see('至少保留一个 Being，不能删除最后一个。')
  close()
  vi.mocked(deleteBeing).mockRejectedValueOnce(new DeleteBeingError('LAST_BEING'))
  open('agents', configured, agent.id)
  await click('删除 Being')
  await click('确认删除')
  await see('至少保留一个 Being，无法删除最后一个。')
  vi.mocked(deleteBeing).mockRejectedValueOnce(new DeleteBeingError('CLEANUP_FAILED'))
  await click('确认删除')
  await see('Being 已删除，但 Chat 清理失败，请重试。')
  vi.mocked(deleteBeing).mockRejectedValueOnce(new DeleteBeingError('FORBIDDEN'))
  await click('确认删除')
  await see('只有已配对的 owner 可以删除 Being。')
  vi.mocked(deleteBeing).mockRejectedValueOnce(new DeleteBeingError('NOT_FOUND'))
  await click('确认删除')
  await see('Being 不存在或已被删除。')
  vi.mocked(deleteBeing).mockRejectedValueOnce(new DeleteBeingError('BEING_DELETE_FAILED'))
  await click('确认删除')
  await see('Being 数据删除失败，未做 Chat 清理，请稍后重试。')
  vi.mocked(deleteBeing).mockRejectedValueOnce(new DeleteBeingError('BEING_DELETE_UNAVAILABLE'))
  await click('确认删除')
  await see('当前 Being 不支持删除，请更新后重试。')
  vi.mocked(deleteBeing).mockRejectedValueOnce(Error('unexpected'))
  await click('确认删除')
  await see('删除失败，请稍后重试。')
})
