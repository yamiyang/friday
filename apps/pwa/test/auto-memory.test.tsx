// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PersonalSettings } from '../src/PersonalSettings'
import { loadPersonal } from '../src/personal'

const first = { id: 'default', name: 'Friday', gender: '', persona: '', memory: '手动记录的偏好' }
const second = { ...first, id: crypto.randomUUID(), name: 'June', memory: '', autoMemory: false }
const state = { model: null, agents: [first, second] }
const one = { id: 'f1', text: '我喜欢喝乌龙茶' }
const two = { id: 'f2', text: '我习惯用 <script> 这个称呼' }
const request = vi.fn<typeof fetch>()
const changed = vi.fn()
const reply = (data: unknown) => request.mockResolvedValueOnce(Response.json(data))
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const sent = (index: number) => JSON.parse(String(request.mock.calls[index]![1]!.body))
const toggle = () => screen.getByRole('switch', { name: '自动记忆' }) as HTMLInputElement
const manual = () => screen.getByTestId('agent-memory') as HTMLTextAreaElement
function open(id?: string) {
  return render(
    <PersonalSettings
      state={state}
      initial={id ? 'agents' : 'new'}
      agentId={id}
      onChange={changed}
      onRemote={vi.fn()}
    />,
  )
}
beforeEach(() => {
  vi.stubGlobal('fetch', request)
})
afterEach(() => {
  cleanup()
  request.mockReset()
  changed.mockReset()
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('defaults to learning in a new Agent without querying its unsaved ID and supports opting out', async () => {
  open()
  expect(toggle().checked).toBe(true)
  expect(screen.queryByTestId('memory-list')).toBeNull()
  fireEvent.click(toggle())
  expect(toggle().checked).toBe(false)
  expect(screen.getByText(/停止.*使用.*已有/)).toBeTruthy()
  expect(request).not.toHaveBeenCalled()
  fireEvent.change(screen.getByTestId('agent-name'), { target: { value: 'Ace' } })
  request.mockImplementationOnce(async (_url, init) =>
    Response.json({ model: null, agents: [JSON.parse(String(init!.body)).agent] }),
  )
  click('保存并聊天')
  await waitFor(() => expect(changed).toHaveBeenCalledOnce())
  expect(sent(0)).toEqual({
    op: 'create',
    agent: { id: expect.any(String), name: 'Ace', gender: '', persona: '', autoMemory: false },
  })
  expect(changed.mock.calls[0]![0].agents[0].autoMemory).toBe(false)
})

it('accepts only boolean preferences and preserves a saved false value when editing notes', async () => {
  reply(state)
  expect(await loadPersonal()).toEqual(state)
  reply({ ...state, agents: [{ ...first, autoMemory: 'false' }] })
  await expect(loadPersonal()).rejects.toThrow()
  open(second.id)
  expect(toggle().checked).toBe(false)
  fireEvent.change(manual(), { target: { value: '固定笔记' } })
  const updated = { ...second, memory: '固定笔记' }
  reply({ ...state, agents: [first, updated] })
  click('保存并聊天')
  await waitFor(() => expect(changed).toHaveBeenCalledOnce())
  expect(sent(2)).toEqual({ op: 'update', agent: updated })
  fireEvent.click(toggle())
  reply({ ...state, agents: [first, { ...updated, autoMemory: true }] })
  click('保存并聊天')
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
  expect(sent(3).agent.autoMemory).toBe(true)
})

it('lazily lists learned facts, forgets one and confirms clearing the rest independently of notes', async () => {
  open(first.id)
  expect(toggle().checked).toBe(true)
  const button = screen.getByTestId('memory-list')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(request).not.toHaveBeenCalled()
  reply({ items: [one, two] })
  click('查看自动记忆')
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(await screen.findByText(one.text)).toBeTruthy()
  expect(screen.getByText(two.text)).toBeTruthy()
  expect(document.querySelector('script')).toBeNull()
  expect(screen.getAllByTestId('memory-item')).toHaveLength(2)
  expect(sent(0)).toEqual({ agent: first.id, op: 'list' })
  const [url, init] = request.mock.calls[0]!
  expect(url).toBe('/local/v1/memory')
  expect(init).toMatchObject({ method: 'POST', cache: 'no-store', mode: 'same-origin' })
  expect(new Headers(init!.headers).get('authorization')).toMatch(/^Bearer /)
  expect(JSON.stringify(localStorage)).not.toContain(one.text)
  reply({ items: [two] })
  fireEvent.click(screen.getAllByTestId('memory-forget')[0]!)
  await waitFor(() => expect(screen.queryByText(one.text)).toBeNull())
  expect(sent(1)).toEqual({ agent: first.id, op: 'forget', id: one.id })
  expect(screen.getByText(two.text)).toBeTruthy()
  click('清空自动记忆')
  expect(screen.getByText(/确定.*清空.*手动/)).toBeTruthy()
  click('取消')
  expect(request).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByTestId('memory-clear'))
  reply({ items: [] })
  click('确认清空')
  expect(await screen.findByText(/暂无自动记忆/)).toBeTruthy()
  expect(sent(2)).toEqual({ agent: first.id, op: 'clear' })
  expect(screen.queryByTestId('memory-item')).toBeNull()
  expect(manual().value).toBe(first.memory)
  expect(changed).not.toHaveBeenCalled()
  click('收起自动记忆')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText(/暂无自动记忆/)).toBeNull()
})

it('keeps failures private and refreshes the list rather than retrying a destructive request', async () => {
  open(second.id)
  request.mockResolvedValueOnce(new Response('secret', { status: 503 }))
  click('查看自动记忆')
  expect((await screen.findByRole('alert')).textContent).not.toContain('secret')
  reply({ items: [one] })
  click('重新读取')
  await screen.findByText(one.text)
  reply({ items: [{ id: '', text: 'secret' }] })
  fireEvent.click(screen.getByTestId('memory-forget'))
  await screen.findByRole('alert')
  expect(document.body.textContent).not.toContain('secret')
  reply({ items: [] })
  click('重新读取')
  await screen.findByText(/暂无自动记忆/)
  expect([0, 1, 2, 3].map((i) => sent(i).op)).toEqual(['list', 'list', 'forget', 'list'])
})

it('discards a delayed read when switching to an Agent with learning disabled', async () => {
  open(first.id)
  let resolve!: (response: Response) => void
  request.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  click('查看自动记忆')
  const signal = request.mock.calls[0]![1]!.signal!
  expect(screen.getByRole('status').textContent).toContain('读取')
  click('返回 Agent 列表')
  expect(signal.aborted).toBe(true)
  click('编辑 June')
  reply({ items: [two] })
  click('查看自动记忆')
  await screen.findByText(two.text)
  expect(sent(1)).toEqual({ agent: second.id, op: 'list' })
  await act(async () => resolve(Response.json({ items: [one] })))
  expect(screen.queryByText(one.text)).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(toggle().checked).toBe(false)
})

it('prevents overlapping writes and does not resubmit retrieved facts as manual notes', async () => {
  open(first.id)
  reply({ items: [one, two] })
  click('查看自动记忆')
  await screen.findByText(one.text)
  let resolve!: (response: Response) => void
  request.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  const [a, b] = screen.getAllByTestId('memory-forget') as HTMLButtonElement[]
  fireEvent.click(a!)
  expect(b!.disabled).toBe(true)
  fireEvent.click(b!)
  expect(request).toHaveBeenCalledTimes(2)
  await act(async () => resolve(Response.json({ items: [two] })))
  reply(state)
  click('保存并聊天')
  await waitFor(() => expect(changed).toHaveBeenCalledOnce())
  expect(sent(2)).toEqual({ op: 'update', agent: first })
})

const modelMemory = () => screen.getByRole('switch', { name: '模型辅助提炼' }) as HTMLInputElement

it('defaults to local extraction without extra model calls until a specific Agent opts in', async () => {
  open(first.id)
  expect(modelMemory().checked).toBe(false)
  expect(screen.getByTestId('agent-model-memory')).toBe(modelMemory())
  expect(screen.getByText(/本机.*额外/)).toBeTruthy()
  fireEvent.click(modelMemory())
  expect(modelMemory().checked).toBe(true)
  expect(screen.getByText(/额外.*一次.*费用/)).toBeTruthy()
  expect(request).not.toHaveBeenCalled()
  const enabled = { ...first, modelMemory: true }
  reply({ ...state, agents: [enabled, second] })
  click('保存并聊天')
  await waitFor(() => expect(changed).toHaveBeenCalledOnce())
  expect(sent(0)).toEqual({ op: 'update', agent: enabled })
  expect(changed.mock.calls[0]![0].agents[0].modelMemory).toBe(true)
  fireEvent.click(modelMemory())
  reply({ ...state, agents: [{ ...first, modelMemory: false }, second] })
  click('保存并聊天')
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
  expect(sent(1)).toEqual({ op: 'update', agent: { ...first, modelMemory: false } })
})

it('retains the model extraction preference while automatic memory is disabled', async () => {
  const opted = { ...first, modelMemory: true }
  const data = { ...state, agents: [opted, second] }
  reply(data)
  const parsed = await loadPersonal()
  expect(parsed).toEqual(data)
  reply({ ...state, agents: [{ ...first, modelMemory: 'true' }] })
  await expect(loadPersonal()).rejects.toThrow()
  render(
    <PersonalSettings
      state={parsed}
      initial="agents"
      agentId={first.id}
      onChange={changed}
      onRemote={vi.fn()}
    />,
  )
  expect(modelMemory().checked).toBe(true)
  fireEvent.click(toggle())
  expect(screen.queryByTestId('agent-model-memory')).toBeNull()
  fireEvent.click(toggle())
  expect(modelMemory().checked).toBe(true)
  fireEvent.click(toggle())
  const disabled = { ...opted, autoMemory: false }
  reply({ ...state, agents: [disabled, second] })
  click('保存并聊天')
  await waitFor(() => expect(changed).toHaveBeenCalledOnce())
  expect(sent(2)).toEqual({ op: 'update', agent: disabled })
})
