import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  inheritModel,
  resetModel,
  saveAgent,
  saveModel,
  type AgentProfile,
  type PersonalState,
} from '../../src/personal'
import { PersonalSettings } from '../../src/PersonalSettings'
import {
  absent,
  announced,
  click,
  close,
  editor,
  exposed,
  fill,
  fillAfter,
  focus,
  holds,
  mount,
  one,
  press,
  see,
  shown,
} from './canvas'
import { deferred } from './fixture'

vi.mock('../../src/personal', async (original) => ({
  ...(await original<typeof import('../../src/personal')>()),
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
const configured: PersonalState = { model, agents: [agent, second] }
const blank: PersonalState = { model: null, agents: [] }
const linked: PersonalState = { ...configured, agent: 'linked' }
const onChange = vi.fn()
const onRemote = vi.fn()
function open(
  initial: 'model' | 'agents' | 'new' = 'model',
  state: PersonalState = blank,
  agentId?: string,
) {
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
/** The key field is reached by Tab, because it stays out of the accessibility tree. */
const key = (value: string) => fillAfter('Base URL', value)
const save = () => click('保存并启用')
const changed = () => vi.waitFor(() => expect(onChange).toHaveBeenCalledOnce())

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  vi.mocked(saveModel).mockResolvedValue(configured)
  vi.mocked(saveAgent).mockImplementation(async (_op, profile) => ({
    model,
    agents: [...configured.agents, profile],
  }))
  vi.mocked(resetModel).mockResolvedValue({ ...configured, model: null })
})
afterEach(close)

it('saves a model from the keyboard without echoing or storing the key', async () => {
  open()
  await fill('Base URL', model.baseURL)
  await fill('模型名称', ' ' + model.model + ' ')
  await key(' private-fixture ')
  expect(editor().autocomplete).toBe('off')
  expect(exposed()).not.toContain('private-fixture')
  await press('{Enter}')
  await changed()
  expect(onChange).toHaveBeenCalledWith(configured)
  expect(saveModel).toHaveBeenCalledExactlyOnceWith({ ...model, apiKey: 'private-fixture' })
  expect(localStorage.length + sessionStorage.length).toBe(0)
})

it('limits every provider field to what the settings service accepts', async () => {
  open()
  expect((await focus('Base URL')).maxLength).toBe(2048)
  await press('{Tab}')
  await expect.poll(() => editor().maxLength).toBe(8192)
  expect((await focus('模型名称')).maxLength).toBe(256)
})

it.each([
  'not a URL',
  'http://models.example/v1',
  'ftp://localhost',
  'https://user:pass@example.com',
  'https://models.example/path?secret=1',
  'https://models.example/#fragment',
  'https://models.example:99999',
])('rejects the unsafe endpoint %s', async (baseURL) => {
  open()
  await fill('Base URL', baseURL)
  await key('secret')
  await fill('模型名称', 'model')
  await save()
  await see(/有效的 Base URL/)
  expect(announced()).toContain('Base URL')
  expect(saveModel).not.toHaveBeenCalled()
})

it('reuses a saved key only for the same endpoint', async () => {
  open('model', configured)
  await holds('Base URL', model.baseURL)
  await fill('模型名称', 'updated')
  await save()
  await changed()
  expect(saveModel).toHaveBeenCalledExactlyOnceWith({ baseURL: model.baseURL, model: 'updated' })
})

it('drops a typed key when the address changes, checks the text and allows local HTTP', async () => {
  open('model', configured)
  await key('for-the-original-url')
  await fill('Base URL', 'http://localhost:7788/v1')
  await press('{Tab}')
  await expect.poll(() => editor().value).toBe('')
  await save()
  await see(/有效的 API Key/)
  await key('bad key')
  await save()
  await see(/有效的 API Key/)
  await key('valid')
  await fill('模型名称', '   ')
  await save()
  await see('请填写模型名称。')
  expect(saveModel).not.toHaveBeenCalled()
  await fill('模型名称', 'local')
  await press('{Enter}')
  await changed()
  expect(saveModel).toHaveBeenCalledExactlyOnceWith({
    baseURL: 'http://localhost:7788/v1',
    model: 'local',
    apiKey: 'valid',
  })
})

it('prevents duplicate saves and keeps transport errors private', async () => {
  const first = deferred<PersonalState>()
  vi.mocked(saveModel).mockReturnValueOnce(first.promise)
  open('model', configured)
  const button = (await one('button', '保存并启用')).element() as HTMLButtonElement
  button.click()
  button.click()
  expect(saveModel).toHaveBeenCalledOnce()
  await expect.element(await one('button', '保存中…')).toBeDisabled()
  first.reject(Error('credential material'))
  await see(/保存失败/)
  expect(exposed()).not.toContain('credential material')
  expect(onChange).not.toHaveBeenCalled()
  await save()
  await changed()
})

it('asks before it removes a saved model', async () => {
  open('model', configured)
  await click('清除配置')
  await click('取消')
  expect(resetModel).not.toHaveBeenCalled()
  await click('清除配置')
  await click('确认清除')
  await changed()
  expect(onChange).toHaveBeenCalledWith({ ...configured, model: null })
  expect(resetModel).toHaveBeenCalledOnce()
  expect(saveModel).not.toHaveBeenCalled()
})

it('switches sections by keyboard and offers a remote connection', async () => {
  open()
  await (await shown('button', '模型配置')).click()
  await press('{Tab}')
  await press('{Enter}')
  await shown('button', '新建 Being')
  await press('{Shift>}{Tab}{/Shift}')
  await press('{Enter}')
  await shown('textbox', 'Base URL')
  await click('连接远程 Being')
  expect(onRemote).toHaveBeenCalledOnce()
  expect(onChange).not.toHaveBeenCalled()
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
  expect(onChange).toHaveBeenCalledWith({ model, agents: [agent, second, added] }, added.id)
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

it('shows saved profiles read-only and refuses duplicate names', async () => {
  open('agents', configured, 'missing')
  await see('2 个 Being')
  await click('查看 Mia')
  expect((await focus('名字')).readOnly).toBe(true)
  await holds('角色设定', agent.persona)
  await absent('button', '保存并聊天')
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

it('shows the model of the local Friday without a key field or save button', async () => {
  open('model', linked)
  await see('正在使用本机 Friday 的模型配置')
  const url = await focus('Base URL')
  expect([url.readOnly, url.value]).toEqual([true, model.baseURL])
  await press('{Tab}')
  await expect.poll(() => editor().getAttribute('aria-label')).toBe('模型名称')
  expect([editor().readOnly, editor().value]).toEqual([true, model.model])
  await absent('button', '保存并启用')
  expect(saveModel).not.toHaveBeenCalled()
})

it('needs its own key to override the local Friday, and the edit can be undone', async () => {
  open('model', linked)
  await click('手动配置')
  await fill('Base URL', 'https://new.example/v1')
  await fill('模型名称', 'temporary')
  await key('temporary-secret')
  await click('取消手动配置')
  await holds('Base URL', model.baseURL)
  await holds('模型名称', model.model)
  await click('手动配置')
  await holds('模型名称', model.model)
  await focus('Base URL')
  await press('{Tab}')
  await expect.poll(() => editor().maxLength).toBe(8192)
  expect(editor().value).toBe('')
  await fill('模型名称', 'override')
  await save()
  await see(/有效的 API Key/)
  expect(saveModel).not.toHaveBeenCalled()
  await key('chat-only-key')
  await save()
  await changed()
  expect(saveModel).toHaveBeenCalledExactlyOnceWith({
    ...model,
    model: 'override',
    apiKey: 'chat-only-key',
  })
})

it('explains the scope before it disconnects the local Friday', async () => {
  const disconnected: PersonalState = { ...blank, agent: 'available' }
  vi.mocked(resetModel).mockResolvedValue(disconnected)
  open('model', linked)
  await click('清除配置')
  await see(/仅断开 Chat .*不会修改本机 Friday 的配置/)
  await click('确认清除')
  await changed()
  expect(onChange).toHaveBeenCalledWith(disconnected)
  expect(saveModel).not.toHaveBeenCalled()
})

it.each([blank, configured])('reconnects the local Friday without a manual save %#', async (state) => {
  vi.mocked(inheritModel).mockResolvedValue(linked)
  open('model', { ...state, agent: 'available' })
  await key('unused-key')
  await click('使用本机 Friday 配置')
  await changed()
  expect(onChange).toHaveBeenCalledWith(linked)
  expect(inheritModel).toHaveBeenCalledOnce()
  expect(saveModel).not.toHaveBeenCalled()
})
