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
  primary,
  friends: [friend],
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
  await screen.findByTestId('agent')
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
  expect(screen.getByTestId('agent').textContent).toContain(primary.name)
  select('agent')
  expect(screen.getByRole('heading', { name: primary.name })).toBeTruthy()
  expect(screen.getByText(/已连接 Nimbus/)).toBeTruthy()
  await send('first')
  select('friend')
  await send('second')
  select('agent')
  click('Agent 设置')
  expect((screen.getByTestId('friend-memory') as HTMLTextAreaElement).value).toBe(primary.memory)
  const updated = { ...primary, name: 'Cloud' }
  http.mockResolvedValueOnce(Response.json({ ...state, primary: updated }))
  fire.change(screen.getByTestId('friend-name'), { target: { value: updated.name } })
  select('save-friend')
  await screen.findByRole('heading', { name: 'Cloud' })
  expect(screen.getByTestId('agent').textContent).toContain('Cloud')
  expect(screen.queryByText('answer first')).toBeNull()
  expect(JSON.parse(String(http.mock.calls[1]![1]!.body))).toEqual({ primary: updated })
  await send('third')
  select('friend')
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
  select('agent')
  expect(screen.getByRole('heading', { name: primary.name })).toBeTruthy()
  expect(screen.getByText(/已内置 Nimbus/)).toBeTruthy()
  click('配置模型')
  expect(screen.getByTestId('model-key')).toBeTruthy()
})
