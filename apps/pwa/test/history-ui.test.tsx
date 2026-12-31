// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent as fire,
  render,
  screen as s,
  waitFor,
  within,
} from '@testing-library/react'
import { createIdentity } from '@friday/core'
import { App } from '../src/App'
import type { Direct } from '../src/direct'
import { LocalDraft } from '../src/lib/drafts'
import { runAgent, approve } from '../src/agent'

vi.mock('../src/agent', async (original) => ({
  ...(await original<typeof import('../src/agent')>()),
  runAgent: vi.fn(),
  approve: vi.fn(),
}))
const identity = createIdentity().identity
const direct = {
  name: 'Me',
  identity,
  start: vi.fn(async () => {}),
  stop: vi.fn(),
  draft: (id: string) => new LocalDraft(localStorage, identity, id),
}
const primary = { id: 'default', name: 'Friday', persona: '', gender: '' }
const second = { ...primary, id: crypto.randomUUID(), name: 'Saturday' }
const latest = {
  session: crypto.randomUUID(),
  title: 'First topic',
  preview: 'last question',
  updatedAt: 1700000000,
}
const earlier = {
  session: crypto.randomUUID(),
  title: 'Another topic',
  preview: 'another question',
  updatedAt: 1600000000,
}
const turn = {
  message: latest.preview,
  createdAt: latest.updatedAt,
  thinking: false,
  parts: [{ type: 'text', text: 'saved answer' }],
  usage: { steps: 2, used: 120 },
}
const tool = {
  type: 'tool',
  name: 'fs.read',
  id: crypto.randomUUID(),
  args: { path: 'a' },
  status: 'done',
  result: 'saved result',
}
const state = {
  model: { baseURL: 'https://example.invalid', model: 'fake' },
  agents: [primary, second],
  history: { default: latest },
}
const http = vi.fn<typeof fetch>()
const reply = (data: unknown, status = 200) =>
  http.mockResolvedValueOnce(Response.json(data, { status }))
const payload = () => JSON.parse(String(http.mock.calls.at(-1)![1]!.body))
const click = (name: string) => fire.click(s.getByRole('button', { name }))
const select = (index = 0) => fire.click(s.getAllByTestId('agent')[index]!)
const editor = () => s.getByTestId('composer') as HTMLTextAreaElement
const type = (text: string) => fire.change(editor(), { target: { value: text } })
const send = async (text: string) => {
  type(text)
  await act(async () => {
    fire.keyDown(editor(), { key: 'Enter' })
  })
}
const mount = async (data: unknown = state) => {
  reply(data)
  render(<App direct={direct as unknown as Direct} reload={vi.fn()} />)
  await s.findAllByTestId('agent')
}
const open = async (items = [latest, earlier], before?: number) => {
  reply({ items, before })
  click('历史对话')
  const dialog = within(s.getByRole('dialog', { name: '历史对话' }))
  return dialog.findAllByTestId('history-item')
}
beforeEach(() => {
  document.head.insertAdjacentHTML('beforeend', '<meta name="friday-mode" content="personal">')
  vi.stubGlobal('fetch', http)
  vi.mocked(runAgent).mockImplementation(async (_cfg, _session, text, emit) => {
    emit({ type: 'text', text: 'new answer ' + text })
    emit({ type: 'done', steps: 1, used: 3 })
  })
})
afterEach(() => {
  cleanup()
  document.querySelector('meta[name=friday-mode]')!.remove()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('lazily restores a local Agent and keeps the same session for new runs and older pages', async () => {
  await mount()
  expect(s.getAllByTestId('agent')[0]!.textContent).toContain(latest.preview)
  expect(http).toHaveBeenCalledTimes(1)
  reply({ turns: [turn], before: 27 })
  select()
  await s.findByText('saved answer')
  expect(payload()).toEqual({ agent: 'default', op: 'read', session: latest.session })
  expect(http.mock.calls[1]![0]).toBe('/local/v1/history')
  expect(http.mock.calls[1]![1]).toMatchObject({
    method: 'POST',
    mode: 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + localStorage.getItem('friday.personal.v1') },
  })
  expect(runAgent).not.toHaveBeenCalled()
  select(1)
  expect(s.queryByText('saved answer')).toBeNull()
  select()
  expect(http).toHaveBeenCalledTimes(2)
  await send('next')
  expect(vi.mocked(runAgent).mock.calls[0]![1]).toBe(latest.session)
  reply({ turns: [{ ...turn, message: 'previous question', parts: [tool] }] })
  click('加载更早的消息')
  await s.findByText('saved result')
  expect(payload()).toEqual({ agent: 'default', op: 'read', session: latest.session, before: 27 })
  const messages = document.querySelector('.messages')!.textContent!
  expect(messages.indexOf('saved result')).toBeLessThan(messages.indexOf('saved answer'))
  expect(messages.indexOf('saved answer')).toBeLessThan(messages.indexOf('new answer next'))
  expect(s.queryByRole('button', { name: '加载更早的消息' })).toBeNull()
  expect(approve).not.toHaveBeenCalled()
})

it('isolates drafts between saved sessions and a fresh conversation, with paged selection', async () => {
  await mount()
  reply({ turns: [turn] })
  select()
  await s.findByText('saved answer')
  type('draft A')
  click('新对话')
  expect(editor().value).toBe('')
  expect(s.queryByText('saved answer')).toBeNull()
  expect(http).toHaveBeenCalledTimes(2)
  await send('fresh')
  expect(vi.mocked(runAgent).mock.calls[0]![1]).not.toBe(latest.session)
  const items = await open([latest], 35)
  expect(items[0]!.textContent).toContain(latest.title)
  expect(items[0]!.textContent).toContain(latest.preview)
  expect(payload()).toEqual({ agent: 'default', op: 'list' })
  reply({ items: [earlier] })
  click('更早的对话')
  await s.findByText(earlier.title)
  expect(payload()).toEqual({ agent: 'default', op: 'list', before: 35 })
  reply({ turns: [{ ...turn, message: 'another', parts: [{ type: 'text', text: 'old answer' }] }] })
  fire.click(s.getAllByTestId('history-item')[1]!)
  await s.findByText('old answer')
  expect(s.queryByRole('dialog')).toBeNull()
  expect(editor().value).toBe('')
  await send('more')
  expect(vi.mocked(runAgent).mock.calls[1]![1]).toBe(earlier.session)
  type('draft B')
  const next = await open()
  reply({ turns: [turn] })
  fire.click(next[0]!)
  await s.findByText('saved answer')
  expect(editor().value).toBe('draft A')
  expect(s.queryByText('old answer')).toBeNull()
  fire.click((await open())[0]!)
  expect(s.queryByRole('dialog')).toBeNull()
  expect(payload()).toEqual({ agent: 'default', op: 'list' })
  expect(editor().value).toBe('draft A')
})

it('rejects stale approval snapshots, retries read failures and only renders interrupted or completed records', async () => {
  await mount()
  reply({ turns: [{ ...turn, parts: [{ ...tool, status: 'approval' }] }] })
  select()
  await s.findByText(/无法读取历史消息/)
  expect(s.queryByTestId('composer')).toBeNull()
  expect(s.queryByText('允许一次')).toBeNull()
  reply({
    turns: [
      {
        message: 'unfinished',
        createdAt: 1700000001,
        thinking: false,
        parts: [tool],
        error: 'INTERRUPTED',
      },
    ],
    before: 18,
  })
  click('重试')
  await s.findByText(/本轮对话已中断/)
  expect(s.getByText('saved result')).toBeTruthy()
  expect(s.queryByText('允许一次')).toBeNull()
  expect(s.queryByText('重试')).toBeNull()
  reply({ error: 'secret' }, 500)
  click('加载更早的消息')
  await s.findByText(/无法读取历史消息/)
  expect(s.getByText('saved result')).toBeTruthy()
  expect(s.queryByText('secret')).toBeNull()
  reply({ turns: [turn] })
  click('重试')
  await s.findByText('saved answer')
  expect(payload()).toEqual({ agent: 'default', op: 'read', session: latest.session, before: 18 })
  expect(runAgent).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
})

it('does not let a slow restore replace a newer session', async () => {
  await mount()
  let finish!: (response: Response) => void
  http.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  select()
  expect(s.getByText('正在读取历史消息…')).toBeTruthy()
  const signal = http.mock.calls.at(-1)![1]!.signal!
  click('新对话')
  expect(signal.aborted).toBe(true)
  await send('independent')
  await act(async () => finish(Response.json({ turns: [turn] })))
  expect(s.queryByText('saved answer')).toBeNull()
  expect(s.getByText('new answer independent')).toBeTruthy()
  expect(s.queryByText(/无法读取历史消息/)).toBeNull()
})

it('requires confirmation and only clears the active conversation on successful deletion', async () => {
  await mount()
  reply({ turns: [turn] })
  select()
  await s.findByText('saved answer')
  type('pending')
  await open()
  const remove = (i: number) => fire.click(s.getAllByTestId('history-delete')[i]!)
  remove(1)
  expect(s.getByText(/长期记忆/)).toBeTruthy()
  click('取消')
  expect(payload()).toEqual({ agent: 'default', op: 'list' })
  remove(1)
  reply({ error: 'BUSY' }, 409)
  click('确认删除')
  await s.findByText(/正在生成/)
  expect(s.getByText('saved answer')).toBeTruthy()
  reply({ ok: false })
  click('确认删除')
  await s.findByText(/删除失败/)
  reply({ ok: true })
  click('确认删除')
  await waitFor(() => expect(s.getAllByTestId('history-item')).toHaveLength(1))
  expect(payload()).toEqual({ agent: 'default', op: 'delete', session: earlier.session })
  expect(editor().value).toBe('pending')
  expect(s.getByText('saved answer')).toBeTruthy()
  remove(0)
  reply({ ok: true })
  click('确认删除')
  await s.findByText('暂无历史对话')
  click('关闭')
  expect(s.queryByText('saved answer')).toBeNull()
  expect(editor().value).toBe('')
  expect(s.getAllByTestId('agent')[0]!.textContent).not.toContain(latest.preview)
  select(1)
  select()
  expect(payload()).toEqual({ agent: 'default', op: 'delete', session: latest.session })
  expect(runAgent).not.toHaveBeenCalled()
})

it('shows empty history and allows retry on another Agent without loading the first one', async () => {
  await mount()
  select(1)
  http.mockRejectedValueOnce(Error('private'))
  click('历史对话')
  await s.findByText(/无法读取历史对话/)
  expect(s.queryByText(/private/)).toBeNull()
  reply({ items: [] })
  click('重试')
  await s.findByText('暂无历史对话')
  expect(payload()).toEqual({ agent: second.id, op: 'list' })
  click('关闭')
  expect(http).toHaveBeenCalledTimes(3)
})

it('keeps a storage failure visible without offering to rerun a potentially completed tool', async () => {
  await mount()
  select(1)
  vi.mocked(runAgent).mockImplementationOnce(async (_cfg, _session, _text, emit) => {
    emit({ type: 'error', code: 'HISTORY_UNAVAILABLE' })
  })
  await send('hello')
  expect(s.getByText(/无法保存历史消息/)).toBeTruthy()
  expect(s.queryByText('重试')).toBeNull()
  expect(runAgent).toHaveBeenCalledTimes(1)
})

it('cancels a dismissed history picker without leaking errors into a later one', async () => {
  await mount()
  select(1)
  let finish!: (response: Response) => void
  http.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  click('历史对话')
  const signal = http.mock.calls.at(-1)![1]!.signal!
  click('关闭')
  expect(signal.aborted).toBe(true)
  await open([latest])
  await act(async () => finish(Response.json({ items: [earlier] })))
  expect(s.getAllByTestId('history-item')).toHaveLength(1)
  expect(s.queryByText(earlier.title)).toBeNull()
})

it('keeps a pending deletion modal open and removes only the matching encrypted draft', async () => {
  await mount()
  reply({ turns: [turn] })
  select()
  await s.findByText('saved answer')
  type('draft A')
  const key = Object.keys(localStorage).find((k) => k.startsWith('friday.draft.v1:'))!
  expect(localStorage.getItem(key)).toBeTruthy()
  await open()
  fire.click(s.getAllByTestId('history-delete')[0]!)
  let finish!: (response: Response) => void
  http.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  click('确认删除')
  click('关闭')
  expect(s.getByRole('dialog')).toBeTruthy()
  expect(localStorage.getItem(key)).toBeTruthy()
  await act(async () => finish(Response.json({ ok: true })))
  expect(localStorage.getItem(key)).toBeNull()
})

it('does not claim database deletion failed if the browser denies draft removal', async () => {
  await mount()
  select(1)
  await open([earlier])
  fire.click(s.getByTestId('history-delete'))
  reply({ ok: true })
  const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => {
    throw Error('private')
  })
  try {
    click('确认删除')
    await s.findByText('暂无历史对话')
    expect(s.getByText(/无法清除本地草稿/)).toBeTruthy()
    expect(s.queryByText('private')).toBeNull()
  } finally {
    remove.mockRestore()
  }
})

it('lets the user recover by deleting a conversation that cannot be opened', async () => {
  await mount()
  reply({ error: 'unavailable' }, 503)
  select()
  await s.findByText(/无法读取历史消息/)
  await open([latest])
  fire.click(s.getByTestId('history-delete'))
  reply({ ok: true })
  click('确认删除')
  await s.findByText('暂无历史对话')
  click('关闭')
  expect(editor().value).toBe('')
  expect(s.queryByText(/无法读取历史消息/)).toBeNull()
})

it('preserves the reader position when prepending older messages', async () => {
  await mount()
  reply({ turns: [turn], before: 9 })
  select()
  await s.findByText('saved answer')
  const messages = document.querySelector('.messages')!
  let height = 900
  Object.defineProperty(messages, 'scrollHeight', { get: () => height })
  messages.scrollTop = 20
  fire.scroll(messages)
  reply({ turns: [{ ...turn, message: 'earlier message', parts: [tool] }] })
  click('加载更早的消息')
  height += 400
  await s.findByText('saved result')
  expect(messages.scrollTop).toBe(420)
})

it('never opens the unsent new-chat draft while restoring and keeps pending loads Agent-specific', async () => {
  direct.draft('agent').write('new only')
  await mount({ ...state, model: null })
  click('关闭')
  let finish!: (response: Response) => void
  http.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  const drafts = vi.spyOn(direct, 'draft')
  try {
    select()
    expect(drafts).not.toHaveBeenCalledWith('agent')
    expect(s.getAllByTestId('agent')[0]!.textContent).toContain(latest.preview)
    select(1)
    type('unrelated')
    await act(async () => finish(Response.json({ turns: [turn] })))
    expect(editor().value).toBe('unrelated')
    expect(s.queryByText('saved answer')).toBeNull()
    select()
    expect(s.getByText('saved answer')).toBeTruthy()
    expect(editor().value).toBe('')
    expect(runAgent).not.toHaveBeenCalled()
  } finally {
    drafts.mockRestore()
  }
})

it('keeps a newer conversation if a deletion from a previous view completes late', async () => {
  await mount()
  reply({ turns: [turn] })
  select()
  await s.findByText('saved answer')
  await open([latest])
  fire.click(s.getByTestId('history-delete'))
  let finish!: (response: Response) => void
  http.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  click('确认删除')
  select(1)
  select()
  click('新对话')
  await send('newer chat')
  type('still here')
  await act(async () => finish(Response.json({ ok: true })))
  expect(editor().value).toBe('still here')
  expect(s.getByText('new answer newer chat')).toBeTruthy()
})

it('keeps the previous cursor when the last item of a page is deleted', async () => {
  await mount()
  select(1)
  await open([latest], 9)
  fire.click(s.getByTestId('history-delete'))
  reply({ ok: true })
  click('确认删除')
  await s.findByText('更早的对话')
  expect(s.queryByText('暂无历史对话')).toBeNull()
  reply({ items: [earlier] })
  click('更早的对话')
  await s.findByText(earlier.title)
  expect(payload()).toEqual({ agent: second.id, op: 'list', before: 9 })
})

it('keeps the composer draft while disabling sends during earlier page requests', async () => {
  await mount()
  reply({ turns: [turn], before: 12 })
  select()
  await s.findByText('saved answer')
  let finish!: (response: Response) => void
  http.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  click('加载更早的消息')
  type('pending prompt')
  expect((s.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(true)
  expect(editor().getAttribute('aria-busy')).toBe('true')
  await act(async () => finish(Response.json({ turns: [] })))
  expect(editor().value).toBe('pending prompt')
  expect((s.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(false)
  expect(runAgent).not.toHaveBeenCalled()
})

const drives = { curiosity: 0.2, rest: 0.3, achievement: 0, conservation: 0, affiliation: 0.5 }
const weights = { direct: 0, verify: 0, explore: 0 }
const mind = {
  pleasure: 62,
  affect: { valence: 0.24, arousal: 0.35, control: 0.55, relief: 0.1, disappointment: 0 },
  reasoningEffort: 'medium',
  emotion: 'satisfaction',
  lastTurn: 'delivered',
  reliability: 0.94,
  valence: 0.24,
  mood: -0.1,
  fatigue: 0.32,
  pressure: 0,
  drives,
  signals: {
    reward: 0.18,
    adaptation: 0.03,
    progress: 1,
    information: 0,
    social: 0,
    cost: 124,
    surprise: 0.04,
  },
  preferences: weights,
  tendencies: weights,
  strategy: 'direct',
  alternatives: [
    { strategy: 'direct', score: 0.21 },
    { strategy: 'verify', score: 0.04 },
    { strategy: 'explore', score: 0.03 },
  ],
}
const insight = {
  at: 1700000000000,
  state: mind,
  recent: [{ finished: 1700000000000, strategy: 'verify', outcome: 'delivered' }],
  life: { phase: 'awake', sleepHour: 3, timeZone: 'UTC', contacts: 1, rests: 1 },
  balance: { interactive: 600, maintenance: 0, pending: null },
  critic: { dailyTokens: 800, remaining: 750 },
  learned: [{ id: '1', label: '爱好', text: '夜跑', status: 'claim' }],
  dreams: [
    { id: 1, at: 1700000000000, kind: 'sleep' },
    { id: 2, at: 1700010000000, kind: 'dream' },
  ],
  links: [{ a: '爱好', b: '运动' }],
}
it('shows native memories and individual sleep events without writing anything', async () => {
  await mount()
  reply({ turns: [turn] })
  select()
  await s.findByText('saved answer')
  expect(editor().maxLength).toBe(4096)
  reply(insight)
  click('Being 状态')
  await s.findByText('满足')
  expect(s.getByText('唤醒度')).toBeTruthy()
  expect(s.getByText('掌控感')).toBeTruthy()
  expect(s.getByText('55%')).toBeTruthy()
  expect(s.getByText(/推理强度 · 中/)).toBeTruthy()
  expect(s.getByText(/做梦需求/)).toBeTruthy()
  expect(payload()).toEqual({ agent: 'default', op: 'inspect', session: latest.session })
  expect(s.getByText('124')).toBeTruthy()
  expect(s.getByText('好奇')).toBeTruthy()
  click('记忆')
  expect(s.getByText('夜跑')).toBeTruthy()
  click('梦境')
  expect(s.getByText(/· 后台做梦$/)).toBeTruthy()
  expect(s.getByText('运动')).toBeTruthy()
  expect(s.getByText(/UTC/)).toBeTruthy()
  expect(s.queryByText('立即整理本会话')).toBeNull()
  expect(payload().op).toBe('inspect')
})
it('handles an empty individual, refreshes failures and aborts a pending view', async () => {
  await mount({ ...state, history: {} })
  select(1)
  reply({}, 503)
  click('Being 状态')
  await s.findByRole('alert')
  reply({
    ...insight,
    state: { ...mind, signals: { ...mind.signals, cost: null }, lastTurn: 'none', emotion: 'calm' },
    dreams: [],
    links: [],
    balance: { ...insight.balance, pending: 'busy' },
    learned: [],

    recent: [],
  })
  click('重试')
  await s.findByText('平静')
  expect(s.getByText(/等待结算/)).toBeTruthy()
  expect(payload()).toEqual({ agent: second.id, op: 'inspect' })
  click('记忆')
  expect(s.getByText('暂无可见记忆')).toBeTruthy()
  click('梦境')
  expect(s.queryByText('立即整理本会话')).toBeNull()
  let reject!: (reason: unknown) => void
  http.mockImplementationOnce(
    () =>
      new Promise((_, no) => {
        reject = no
      }),
  )
  click('刷新状态')
  click('关闭')
  await act(async () => reject(Error()))
})
