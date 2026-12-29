// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PersonalSettings } from '../src/PersonalSettings'
import {
  resetModel,
  inheritModel,
  saveFriends,
  savePrimary,
  saveModel,
  type Friend,
  type PersonalState,
} from '../src/personal'
import { avatarUrl } from '../src/components/Avatar'

vi.mock('../src/personal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/personal')>()),
  savePrimary: vi.fn(),
  saveModel: vi.fn(),
  saveFriends: vi.fn(),
  resetModel: vi.fn(),
  inheritModel: vi.fn(),
}))

const model = { baseURL: 'https://models.example/v1', model: 'example-model' }
const friend: Friend = {
  id: crypto.randomUUID(),
  name: 'Mia',
  gender: '女',
  persona: 'Talk about literature',
}
const second: Friend = { id: crypto.randomUUID(), name: 'June', gender: '', persona: '' }
const configured = { model, friends: [friend, second] }
const blank: PersonalState = { model: null, friends: [] }
const onChange = vi.fn(),
  onRemote = vi.fn()
function open(
  initial: 'model' | 'friends' | 'new' = 'model',
  state: PersonalState = blank,
  friendId?: string,
) {
  return render(
    <PersonalSettings
      state={state}
      initial={initial}
      friendId={friendId}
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
  vi.mocked(saveFriends).mockImplementation(async (friends) => ({ model, friends }))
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
  expect(document.activeElement).toBe(tab('虚拟好友'))
  expect(screen.getByRole('tabpanel').textContent).toContain('新建虚拟好友')
  fireEvent.keyDown(tab('虚拟好友'), { key: 'Tab' })
  expect(tab('虚拟好友').getAttribute('aria-selected')).toBe('true')
  fireEvent.keyDown(tab('虚拟好友'), { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(tab('模型配置'))
  click('连接远程 Agent')
  expect(onRemote).toHaveBeenCalledOnce()
  expect(onChange).not.toHaveBeenCalled()
})

it('creates a friend with a stable preview, trims fields and opens their conversation', async () => {
  open('friends', configured)
  click('新建虚拟好友')
  expect(field('friend-name').maxLength).toBe(40)
  expect(field('friend-gender').maxLength).toBe(20)
  expect(field('friend-persona').maxLength).toBe(2000)
  const src = document.querySelector('img')!.getAttribute('src')
  edit('friend-name', '   ')
  fireEvent.click(field('save-friend'))
  expect(screen.getByRole('alert').textContent).toContain('名字')
  expect(saveFriends).not.toHaveBeenCalled()
  edit('friend-name', ' 小雨 ')
  edit('friend-gender', ' 女 ')
  edit('friend-persona', ' 喜欢读诗\n热爱写作 ')
  fireEvent.click(field('save-friend'))
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce())
  const saved = vi.mocked(saveFriends).mock.calls[0]![0]
  const added = saved[2]!
  expect(added.id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
  expect(src).toBe(avatarUrl(added.id))
  expect(saved).toEqual([
    friend,
    second,
    { id: added.id, name: '小雨', gender: '女', persona: '喜欢读诗\n热爱写作' },
  ])
  expect(onChange).toHaveBeenCalledWith({ model, friends: saved }, added.id)
  expect(configured.friends).toHaveLength(2)
})

it('accepts just a name on direct creation and offers a way back to the list', async () => {
  open('new')
  click('返回好友列表')
  click('新建虚拟好友')
  edit('friend-name', 'Solo')
  fireEvent.click(field('save-friend'))
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce())
  expect(saveFriends).toHaveBeenCalledWith([
    { id: expect.any(String), name: 'Solo', persona: '', gender: '' },
  ])
})

it('updates the requested friend by id and leaves every other friend untouched', async () => {
  open('friends', configured, friend.id)
  expect(field('friend-name').value).toBe(friend.name)
  expect(field('friend-gender').value).toBe(friend.gender)
  expect(field('friend-persona').value).toBe(friend.persona)
  edit('friend-name', 'Nova')
  fireEvent.click(field('save-friend'))
  const friends = [{ ...friend, name: 'Nova' }, second]
  await waitFor(() =>
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ model, friends }, friend.id),
  )
  expect(saveFriends).toHaveBeenCalledWith(friends)
})

it('falls back to the list for missing friends and confirms deletion', async () => {
  open('friends', configured, 'unknown')
  click('编辑 Mia')
  click('删除好友')
  click('取消')
  expect(saveFriends).not.toHaveBeenCalled()
  click('删除好友')
  click('确认删除')
  await waitFor(() =>
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ model, friends: [second] }, 'agent'),
  )
  expect(saveFriends).toHaveBeenCalledExactlyOnceWith([second])
})

it('keeps editing available at the limit and rejects direct creation', () => {
  const full = {
    model,
    friends: Array.from({ length: 20 }, (_, i) => ({
      ...friend,
      id: crypto.randomUUID(),
      name: 'Friend ' + i,
    })),
  }
  open('new', full)
  expect(button('新建虚拟好友').hasAttribute('disabled')).toBe(true)
  expect(screen.queryByTestId('friend-name')).toBeNull()
  click('编辑 Friend 19')
  expect(field('friend-name').value).toBe('Friend 19')
})

it.each([
  ['friend-gender', 21],
  ['friend-persona', 2001],
] as const)(
  'rechecks %s limits on submit even if a pasted value bypassed maxlength',
  (id, size) => {
    open('new')
    edit('friend-name', 'Mia')
    edit(id, 'x'.repeat(size))
    fireEvent.click(field('save-friend'))
    expect(screen.getByRole('alert').textContent).toContain('2000')
    expect(saveFriends).not.toHaveBeenCalled()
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
const profiles = { ...configured, primary, catalog }
const choice = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement
it('offers the same private memory and capability controls for the default and additional profiles', async () => {
  open('friends', profiles)
  expect(document.body.textContent).not.toContain(primary.memory)
  click('编辑 暖阳')
  expect(screen.queryByRole('button', { name: '删除好友' })).toBeNull()
  expect(field('friend-memory').value).toBe(primary.memory)
  expect(field('friend-memory').maxLength).toBe(4000)
  expect(choice('写作助手').checked).toBe(true)
  expect(choice('文献检索').checked).toBe(false)
  expect(choice('论文库').checked).toBe(true)
  expect(choice('便签').checked).toBe(false)
  expect(screen.getByText(/MCP.*确认/)).toBeTruthy()
  edit('friend-name', '冬日')
  edit('friend-gender', '女')
  edit('friend-persona', '写作者')
  edit('friend-memory', '  喜欢下雪  ')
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
  vi.mocked(savePrimary).mockResolvedValue({ ...profiles, primary: next })
  click('保存并聊天')
  await waitFor(() =>
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...profiles, primary: next }, 'default'),
  )
  expect(savePrimary).toHaveBeenCalledExactlyOnceWith(next)
  expect(saveFriends).not.toHaveBeenCalled()
})

it('uses a safe editable default even when a legacy server omitted the primary profile and catalog', () => {
  open('friends', configured, 'default')
  expect(field('friend-name').value).toBe('Friday Agent')
  expect(field('friend-memory').value).toBe('')
  expect(document.querySelector('img')!.getAttribute('src')).toBe(avatarUrl('friday-agent'))
  expect(screen.queryByRole('checkbox')).toBeNull()
  edit('friend-memory', 'A'.repeat(4001))
  click('保存并聊天')
  expect(screen.getByRole('alert').textContent).toContain('4000')
  expect(savePrimary).not.toHaveBeenCalled()
})

it('starts new profiles without grants or copied memories, then saves only checked IDs', async () => {
  open('new', profiles)
  expect(field('friend-memory').value).toBe('')
  for (const item of screen.getAllByRole('checkbox'))
    expect((item as HTMLInputElement).checked).toBe(false)
  edit('friend-name', '独立角色')
  edit('friend-memory', '  本角色的记忆  ')
  fireEvent.click(choice('便签'))
  fireEvent.click(choice('写作助手'))
  click('保存并聊天')
  await waitFor(() => expect(saveFriends).toHaveBeenCalledOnce())
  expect(saveFriends).toHaveBeenCalledWith([
    ...profiles.friends,
    {
      id: expect.any(String),
      name: '独立角色',
      gender: '',
      persona: '',
      memory: '本角色的记忆',
      skills: ['write'],
      mcp: ['notes'],
    },
  ])
  expect(savePrimary).not.toHaveBeenCalled()
})

it('keeps other profiles intact when clearing memory and unavailable permissions on one friend', async () => {
  const edited = { ...friend, skills: ['write', 'retired'], mcp: ['notes'], memory: 'a note' }
  open('friends', { ...profiles, friends: [edited, second] }, edited.id)
  edit('friend-memory', '')
  fireEvent.click(choice('便签'))
  click('保存并聊天')
  await waitFor(() =>
    expect(saveFriends).toHaveBeenCalledWith([
      { ...edited, memory: '', skills: ['write'], mcp: [] },
      second,
    ]),
  )
  expect(savePrimary).not.toHaveBeenCalled()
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
    open('friends', { ...profiles, local }, 'default')
    expect(screen.getByText(workspace)).toBeTruthy()
    expect(screen.getByText(terminal)).toBeTruthy()
    expect(screen.getByText(trust)).toBeTruthy()
  },
)
