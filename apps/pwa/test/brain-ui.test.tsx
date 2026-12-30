// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent as fire, render, screen, waitFor } from '@testing-library/react'
import { createIdentity } from '@friday/core'
import { App } from '../src/App'
import type { Direct } from '../src/direct'
import { LocalDraft } from '../src/lib/drafts'
import { runAgent } from '../src/agent'

vi.mock('../src/agent', async (original) => ({
  ...(await original<typeof import('../src/agent')>()),
  runAgent: vi.fn(),
}))
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,AA') } }))
const identity = createIdentity().identity
const direct = {
  name: 'Me',
  identity,
  start: vi.fn(async () => {}),
  stop: vi.fn(),
  draft: (id: string) => new LocalDraft(localStorage, identity, id),
  invite: () => 'https://example.test/#/add?u=' + identity.npub,
}
const primary = {
  id: 'default',
  name: 'Nimbus',
  gender: '女',
  persona: 'Artist',
  memory: 'private: Nimbus',
}
const friend = { ...primary, id: crypto.randomUUID(), name: 'River', memory: 'private: River' }
const state = {
  model: { baseURL: 'https://models.invalid/v1', model: 'fake' },
  agents: [primary, friend],
}
const http = vi.fn<typeof fetch>()
const click = (name: string) => fire.click(screen.getByRole('button', { name }))
const select = (id: string) => fire.click(screen.getByTestId(id))
const send = async (value: string) => {
  const editor = screen.getByTestId('composer')
  fire.change(editor, { target: { value } })
  await act(async () => {
    fire.keyDown(editor, { key: 'Enter' })
  })
}
const mount = async (data: unknown) => {
  http.mockResolvedValueOnce(Response.json(data))
  render(<App direct={direct as unknown as Direct} reload={vi.fn()} />)
  await screen.findAllByTestId('agent')
}
beforeEach(() => {
  const meta = document.createElement('meta')
  meta.name = 'friday-mode'
  meta.content = 'personal'
  document.head.append(meta)
  vi.stubGlobal('fetch', http)
  vi.mocked(runAgent).mockImplementation(async (_cfg, _id, message, emit) => {
    emit({ type: 'text', text: 'answer ' + message })
    emit({ type: 'done', steps: 1, used: 1 })
  })
})
afterEach(() => {
  cleanup()
  document.querySelector('meta[name=friday-mode]')!.remove()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('applies the default identity everywhere and editing it resets only its own live thread', async () => {
  await mount(state)
  expect(screen.getAllByTestId('agent')[0]!.textContent).toContain(primary.name)
  fire.click(screen.getAllByTestId('agent')[0]!)
  expect(screen.getByRole('heading', { name: primary.name })).toBeTruthy()
  expect(screen.getByText(/已连接 Nimbus/)).toBeTruthy()
  await send('first')
  fire.click(screen.getAllByTestId('agent')[1]!)
  await send('second')
  fire.click(screen.getAllByTestId('agent')[0]!)
  click('Agent 设置')
  expect((screen.getByTestId('agent-memory') as HTMLTextAreaElement).value).toBe(primary.memory)
  const updated = { ...primary, name: 'Cloud' }
  http.mockResolvedValueOnce(Response.json({ ...state, agents: [updated, friend] }))
  fire.change(screen.getByTestId('agent-name'), { target: { value: updated.name } })
  select('save-agent')
  await screen.findByRole('heading', { name: 'Cloud' })
  expect(screen.getAllByTestId('agent')[0]!.textContent).toContain('Cloud')
  expect(screen.queryByText('answer first')).toBeNull()
  expect(JSON.parse(String(http.mock.calls[1]![1]!.body))).toEqual({ op: 'update', agent: updated })
  await send('third')
  fire.click(screen.getAllByTestId('agent')[1]!)
  expect(screen.getByText('answer second')).toBeTruthy()
  await send('fourth')
  const [first, second, third, fourth] = vi.mocked(runAgent).mock.calls
  expect(first![1]).not.toEqual(third![1])
  expect(second![1]).toBe(fourth![1])
  expect(third![0].url).toContain('/local/default')
  expect(document.body.textContent).not.toContain('private:')
  click('返回')
  select('invite')
  await waitFor(() =>
    expect((screen.getByTestId('invite-link') as HTMLInputElement).value).toEqual(direct.invite()),
  )
  expect(document.body.innerHTML).not.toContain('private:')
})

it('retains custom identities without a configured model, while opening model setup first', async () => {
  await mount({ ...state, model: null })
  click('关闭')
  fire.click(screen.getAllByTestId('agent')[0]!)
  expect(screen.getByRole('heading', { name: primary.name })).toBeTruthy()
  expect(screen.getByText(/配置模型后即可与 Nimbus 对话/)).toBeTruthy()
  click('配置模型')
  expect(screen.getByTestId('model-key')).toBeTruthy()
})

it('uses the shared editor and removes every profile without bringing Friday back', async () => {
  await mount(state)
  for (const [profile, agents] of [
    [primary, [friend]],
    [friend, []],
  ] as const) {
    fire.click(screen.getAllByTestId('agent')[0]!)
    click('Agent 设置')
    expect(screen.getByText('编辑 Agent')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/虚拟好友|默认好友|编辑默认|删除好友/)
    click('删除 Agent')
    expect(screen.getByText(/历史对话.*长期记忆/)).toBeTruthy()
    http.mockResolvedValueOnce(Response.json({ ...state, agents }))
    click('确认删除')
    await waitFor(() => expect(screen.queryAllByTestId('agent')).toHaveLength(agents.length))
    expect(http.mock.calls.at(-1)![0]).toBe('/local/v1/agents')
    expect(JSON.parse(String(http.mock.calls.at(-1)![1]!.body))).toEqual({
      op: 'delete',
      id: profile.id,
    })
  }
  expect(screen.queryByTestId('composer')).toBeNull()
  select('profile')
  click('Agent 管理')
  expect(screen.queryByTestId('agent-name')).toBeNull()
  click('新建 Agent')
  const field = screen.getByTestId('agent-name') as HTMLInputElement
  expect(field.value).toBe('')
  fire.change(field, { target: { value: 'Echo' } })
  http.mockImplementationOnce(async (_url, init) =>
    Response.json({ ...state, agents: [JSON.parse(String(init!.body)).agent] }),
  )
  select('save-agent')
  await screen.findByRole('heading', { name: 'Echo' })
  expect(screen.getByTestId('agent').getAttribute('data-agent-id')).not.toBe('default')
  expect(screen.getByTestId('agent').querySelector('.badge')!.textContent).toEqual('Agent')
})
it('opens management without a model, including the selected profile from its own settings button', async () => {
  await mount({ ...state, model: null })
  click('关闭')
  fire.click(screen.getAllByTestId('agent')[1]!)
  click('Agent 设置')
  expect((screen.getByTestId('agent-name') as HTMLInputElement).value).toEqual(friend.name)
  click('返回 Agent 列表')
  expect(screen.getAllByText(friend.name).length).toBeGreaterThan(0)
})
