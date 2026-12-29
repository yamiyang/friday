// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  act,
  render,
  screen as s,
  fireEvent as fire,
  waitFor,
  cleanup,
} from '@testing-library/react'
import { StrictMode } from 'react'
import { createIdentity } from '@friday/core'
import { App } from '../src/App'
import type { Direct } from '../src/direct'
import { LocalDraft } from '../src/lib/drafts'
import { runAgent, probe } from '../src/agent'
import type { PersonalState } from '../src/personal'
import type { ComponentProps } from 'react'
import type { PersonalSettings } from '../src/PersonalSettings'

vi.mock('../src/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/agent')>()),
  runAgent: vi.fn(),
  approve: vi.fn(),
  probe: vi.fn(),
}))
const model = { baseURL: 'http://localhost:9898/v1', model: 'chat-test' }
const friend = { id: crypto.randomUUID(), name: '阿秋', gender: '女', persona: '健谈' }
const fresh = { model: null, friends: [] }
const configured = { model, friends: [friend] }
vi.mock('../src/PersonalSettings', () => ({
  PersonalSettings: ({
    initial,
    friendId,
    onChange,
    onRemote,
    state,
  }: ComponentProps<typeof PersonalSettings>) => (
    <div>
      <span>{initial}</span>
      <b>{friendId}</b>
      <button onClick={() => onChange({ model, friends: state.friends })}>set-model</button>
      <button
        onClick={() =>
          onChange({ model, friends: state.friends.length ? state.friends : [friend] }, friend.id)
        }
      >
        add-friend
      </button>
      <button onClick={() => onChange({ model, friends: [] }, 'agent')}>remove-friend</button>
      <button onClick={() => onChange(fresh)}>reset</button>
      <button onClick={onRemote}>remote</button>
    </div>
  ),
}))
const person = createIdentity().identity
const direct = {
  name: 'Bob',
  identity: person,
  start: vi.fn(async () => {}),
  stop: vi.fn(),
  draft: (id: string) => new LocalDraft(localStorage, person, id),
}
const mount = () => render(<App direct={direct as unknown as Direct} reload={vi.fn()} />)
const request = vi.fn<typeof fetch>()
const boot = (state: PersonalState) => {
  request.mockResolvedValueOnce(Response.json(state))
  return mount()
}
const click = (name: string) => fire.click(s.getByRole('button', { name }))
async function send(value: string) {
  const editor = s.getByTestId('composer')
  fire.change(editor, { target: { value } })
  await act(async () => {
    fire.keyDown(editor, { key: 'Enter' })
  })
}
beforeEach(() => {
  const meta = document.createElement('meta')
  meta.name = 'friday-mode'
  meta.content = 'personal'
  document.head.append(meta)
  vi.stubGlobal('fetch', request)
  vi.mocked(runAgent).mockImplementation(async (_cfg, _session, text, emit) => {
    emit({ type: 'text', text: 'reply ' + text })
    emit({ type: 'done', used: 10, steps: 1 })
  })
})
afterEach(() => {
  cleanup()
  document.querySelector('meta[name=friday-mode]')!.remove()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  history.replaceState(null, '', '/')
})
it('starts with visual setup, opens the built-in Agent and keeps separate friend timelines and sessions', async () => {
  boot(fresh)
  expect(await s.findByText('model')).toBeTruthy()
  click('关闭')
  fire.click(s.getByTestId('agent'))
  click('配置模型')
  click('set-model')
  await send('primary')
  expect(s.getByText('reply primary')).toBeTruthy()
  click('新建聊天')
  fire.click(s.getByTestId('new-friend'))
  expect(s.getByText('new')).toBeTruthy()
  click('add-friend')
  expect(s.getByRole('heading', { name: friend.name })).toBeTruthy()
  await send('secondary')
  expect(s.queryByText('reply primary')).toBeNull()
  expect(s.getByText('reply secondary')).toBeTruthy()
  fire.click(s.getByTestId('agent'))
  expect(s.getByText('reply primary')).toBeTruthy()
  await send('tertiary')
  const [a, b, c] = vi.mocked(runAgent).mock.calls
  expect(a![0].url).toBe(location.origin + '/local/default')
  expect(b![0].url).toBe(location.origin + '/local/' + friend.id)
  expect(a![1]).not.toBe(b![1])
  expect(a![1]).toBe(c![1])
  fire.click(s.getByTestId('friend'))
  click('Agent 设置')
  expect(s.getByText('friends')).toBeTruthy()
  expect(s.getByText(friend.id)).toBeTruthy()
  click('remove-friend')
  expect(s.queryByTestId('friend')).toBeNull()
  expect(s.getByText('reply primary')).toBeTruthy()
  fire.click(s.getByTestId('profile'))
  click('模型与虚拟好友')
  click('reset')
  expect(s.queryByText('reply primary')).toBeNull()
})
it('leaves private invitations in front of setup and retries failed local loads', async () => {
  history.replaceState(null, '', '/#/add?u=test')
  request.mockRejectedValueOnce(Error('offline'))
  boot(fresh)
  fire.click(await s.findByRole('button', { name: '重试' }))
  expect(await s.findByRole('dialog', { name: '新建聊天' })).toBeTruthy()
})
it('opens restored friends, supports switching back from a remote gateway and keeps running inputs isolated', async () => {
  boot(configured)
  fire.click(await s.findByTestId('agent'))
  click('Agent 设置')
  click('remote')
  vi.mocked(probe).mockResolvedValueOnce({ name: 'other', model: 'remote-model', tools: [] })
  fire.change(s.getByTestId('token'), { target: { value: 'f'.repeat(48) } })
  fire.click(s.getByTestId('connect-confirm'))
  await s.findByText('remote-model')
  click('Agent 设置')
  click('断开连接')
  expect(s.getByText(model.model)).toBeTruthy()
  fire.click(s.getByTestId('friend'))
  const run = vi.mocked(runAgent)
  run.mockImplementationOnce(
    async (_c, _s, _m, _emit, signal) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('abort')))),
  )
  await send('busy')
  expect(s.getByRole('button', { name: '停止生成' })).toBeTruthy()
  fire.click(s.getByTestId('agent'))
  await send('normal')
  expect(s.getByText('reply normal')).toBeTruthy()
  fire.click(s.getByTestId('friend'))
  click('新对话')
  await waitFor(() => expect(run.mock.calls[0]![4].aborted).toBe(true))
})
it('offers a chat-only fallback for unavailable settings', async () => {
  request.mockRejectedValueOnce(Error('offline'))
  mount()
  fire.click(await s.findByRole('button', { name: '仅使用聊天' }))
  expect(s.getByTestId('agent')).toBeTruthy()
})

it('keeps another friend active when updating one profile and cancels all live calls on model reset or unmount', async () => {
  const other = { ...friend, id: crypto.randomUUID(), name: '莉莉' }
  const view = boot({ model, friends: [friend, other] })
  const run = vi.mocked(runAgent)
  run.mockImplementation(
    async (_c, _s, _m, _emit, signal) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('abort')))),
  )
  await s.findByTestId('agent')
  fire.click(s.getAllByTestId('friend')[0]!)
  await send('before edit')
  click('Agent 设置')
  await act(async () => click('add-friend'))
  expect(run.mock.calls[0]![4].aborted).toBe(true)
  await send('after edit')
  fire.click(s.getByTestId('profile'))
  click('模型与虚拟好友')
  await act(async () => click('reset'))
  expect(run.mock.calls[1]![4].aborted).toBe(true)
  click('配置模型')
  click('set-model')
  await send('unmount')
  view.unmount()
  expect(run.mock.calls[2]![4].aborted).toBe(true)
})

it('binds a browser once despite a StrictMode mount replay', async () => {
  const ticket = crypto.randomUUID()
  history.replaceState(null, '', '/?lang=zh#/link?ticket=' + ticket)
  request.mockResolvedValue(Response.json({ ...configured, agent: 'linked' }))
  render(
    <StrictMode>
      <App direct={direct as unknown as Direct} reload={vi.fn()} />
    </StrictMode>,
  )
  await s.findByTestId('agent')
  expect(request).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0]![1]!.headers).toMatchObject({ 'X-Friday-Link': ticket })
  expect(location.hash).toBe('')
  expect(location.search).toBe('?lang=zh')
})
