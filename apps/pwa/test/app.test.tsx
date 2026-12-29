// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent as fire,
  render,
  screen as s,
  waitFor,
} from '@testing-library/react'
import { LocalDraft } from '../src/lib/drafts'
import { createIdentity } from '@friday/core'
import { App } from '../src/App'
import type { Direct, DirectState } from '../src/direct'
import { approve, runAgent, probe, type AgentEvent } from '../src/agent'
vi.mock('../src/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/agent')>()),
  approve: vi.fn(),
  probe: vi.fn(),
  runAgent: vi.fn(),
}))
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,AA') } }))

const peer = {
  pubkey: 'a'.repeat(64),
  name: 'Alice',
  messages: [{ id: '1', mine: false, text: 'private only', time: 1234 }],
  request: false,
  unread: 1,
}
const identity = createIdentity().identity
const direct = {
  draft: (id: string) => new LocalDraft(localStorage, identity, id),
  identity: { pubkey: 'b'.repeat(64), npub: 'npubTEST' },
  name: 'Bob',
  start: vi.fn(),
  stop: vi.fn(),
  setName: vi.fn(),
  invite: () => 'http://localhost/#/add?u=npubTEST',
  backup: () => 'private key',
  add: vi.fn(),
  read: vi.fn(),
  send: vi.fn(),
}
const view = () => render(<App direct={direct as unknown as Direct} reload={vi.fn()} />)
const click = (label: string) => fire.click(s.getByRole('button', { name: label }))
const input = (el: HTMLElement, value: string) => fire.change(el, { target: { value } })
const send = (value: string) => {
  input(s.getByTestId('composer'), value)
  fire.keyDown(s.getByTestId('composer'), { key: 'Enter' })
}
function state(peers: DirectState['peers'], connected = true) {
  act(() => direct.start.mock.calls[0]![0]({ peers, connected }))
}
const token = 'z'.repeat(48)
const info = { name: 'Friday Agent', model: 'test-llm', tools: ['fs.read', 'fs.write'] }
async function connect() {
  fire.click(s.getByTestId('agent'))
  fire.click(s.getByTestId('connect'))
  input(s.getByTestId('token'), token)
  fire.click(s.getByTestId('connect-confirm'))
  await s.findByText('test-llm')
}
beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  history.replaceState(null, '', '/')
  vi.mocked(probe).mockResolvedValue(info)
  direct.start.mockResolvedValue(undefined)
  direct.read.mockResolvedValue(undefined)
  direct.send.mockResolvedValue(undefined)
  direct.setName.mockResolvedValue(undefined)
  direct.add.mockResolvedValue(peer.pubkey)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  })
})
afterEach(cleanup)

it('connects to the same installation and streams real events, actions, rich answers and usage', async () => {
  view()
  let publish!: (event: AgentEvent) => void
  let finish!: () => void
  vi.mocked(runAgent).mockImplementationOnce(
    (_config, _id, _message, onEvent) =>
      new Promise((resolve) => {
        publish = onEvent
        finish = resolve
      }),
  )
  await connect()
  expect(probe).toHaveBeenCalledWith(
    { url: location.origin + '/agent', token },
    expect.any(AbortSignal),
  )
  expect(document.body.innerHTML).not.toContain(token)
  send('read file')
  expect(s.getAllByText('read file').length).toBeTruthy()
  act(() => publish({ type: 'reasoning', text: 'Checking file' }))
  expect(s.getByText('Checking file')).toBeTruthy()
  const tool = { name: 'fs.write', id: '1', args: { path: 'test.ts', content: 'hello' } }
  act(() => {
    publish({ type: 'tool', ...tool })
    publish({ type: 'approval', ...tool })
  })
  expect(s.getByText(/test.ts/)).toBeTruthy()
  click('允许一次')
  await waitFor(() =>
    expect(approve).toHaveBeenCalledWith(expect.anything(), expect.any(String), '1', true),
  )
  await act(async () => {
    publish({ type: 'result', id: '1', name: 'fs.write', result: 'wrote 5 bytes' })
    publish({ type: 'text', text: '**ready** ![ignore](https://example.org/track)' })
    publish({ type: 'done', used: 12, steps: 2 })
    finish()
  })
  expect(s.getByText('wrote 5 bytes')).toBeTruthy()
  expect(s.getByText('ready').tagName).toBe('STRONG')
  expect(document.querySelector('img[src^=https]')).toBeNull()
  expect(s.getByText(/12 tokens/)).toBeTruthy()
  const copy = s.getAllByRole('button', { name: '复制' })
  fire.click(copy[0]!)
  fire.click(copy.at(-1)!)
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('read file')
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('ready'))
  click('新对话')
  expect(s.queryByText('read file')).toBeNull()
})
it('isolates drafts, prompts for connection and accepts encrypted messages only after consent', async () => {
  view()
  fire.click(s.getByTestId('agent'))
  send('draft')
  click('关闭')
  state([{ ...peer, request: true }])
  fire.click(s.getByTestId('peer'))
  expect(s.getAllByText('private only').length).toBeTruthy()
  fire.click(s.getByTestId('accept'))
  await waitFor(() => expect(direct.add).toHaveBeenCalledWith(peer.pubkey, undefined))
  state([peer])
  send('human message')
  await waitFor(() =>
    expect(direct.send).toHaveBeenCalledWith(peer.pubkey, 'human message', undefined),
  )
  expect(runAgent).not.toHaveBeenCalled()
  fire.click(s.getByTestId('agent'))
  expect((s.getByTestId('composer') as HTMLTextAreaElement).value).toBe('draft')
})
it('shares only the invite, supports deep links, contact entry and backups', async () => {
  history.replaceState(null, '', '/#/add?u=npubTEST')
  view()
  fire.click(s.getByTestId('add-confirm'))
  await waitFor(() => expect(direct.add).toHaveBeenCalledWith('#/add?u=npubTEST', ''))
  await waitFor(() => expect(s.queryByRole('dialog')).toBeNull())
  fire.click(s.getByTestId('invite'))
  click('复制邀请链接')
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(direct.invite())
  click('关闭')
  fire.click(s.getByTestId('profile'))
  expect(s.queryByText('private key')).toBeNull()
  click('显示恢复密钥')
  expect(s.getByText('private key')).toBeTruthy()
})

it('uses the original profile, new chat and invitation controls', async () => {
  view()
  fire.click(s.getAllByRole('button', { name: '新建聊天' })[0]!)
  expect(s.getByRole('dialog')).toBeTruthy()
  click('关闭')
  fire.click(s.getByTestId('profile'))
  click('保存昵称')
  await waitFor(() => expect(s.queryByRole('dialog')).toBeNull())
  expect(direct.setName).toHaveBeenCalledWith('Bob')
})

it('can abort, retry, discard stale streaming events and disconnect', async () => {
  view()
  await connect()
  const run = vi.mocked(runAgent)
  run.mockImplementationOnce(
    async (_c, _s, _m, _on, signal) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(Error()))
      }),
  )
  send('abort me')
  click('停止生成')
  await s.findByText('已停止生成')
  run.mockRejectedValueOnce(Error('secret not for display'))
  click('重试')
  await s.findByText('连接中断，请检查 Agent')
  expect(s.queryByText(/secret not for display/)).toBeNull()
  run.mockImplementationOnce(
    async (_c, _s, _m, emit, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () =>
          queueMicrotask(() => {
            emit({ type: 'text', text: 'stale' })
            resolve()
          }),
        )
      }),
  )
  await act(async () => send('stale turn'))
  fire.click(s.getAllByText('重试')[0]!)
  expect(run).toHaveBeenCalledTimes(3)
  await act(async () => click('新对话'))
  expect(s.queryByText(/stale/)).toBeNull()
  click('Agent 设置')
  click('断开连接')
  expect(s.getByTestId('connect')).toBeTruthy()
})

it('shows storage, read and acceptance failures and retains failed drafts', async () => {
  direct.start.mockRejectedValueOnce(new Error())
  view()
  await s.findByText(/无法打开本地消息库/)
  direct.read.mockRejectedValueOnce(new Error())
  state([{ ...peer, request: true }])
  fire.click(s.getByTestId('peer'))
  await s.findByText('未能标记为已读')
  direct.add.mockRejectedValueOnce(new Error())
  input(s.getByLabelText('备注名'), 'Remote')
  fire.click(s.getByTestId('accept'))
  await s.findByText('无法接受请求')
  state([{ ...peer, unread: 0, messages: [] }], false)
  expect(s.getByText(/只有会话成员/)).toBeTruthy()
  direct.send.mockRejectedValueOnce(new Error())
  send('keep me')
  await s.findByText('发送失败，请重试')
  const composer = s.getByTestId('composer') as HTMLTextAreaElement
  expect(composer.value).toBe('keep me')
  click('联系人信息')
  expect(s.getByText(peer.pubkey)).toBeTruthy()
  click('关闭')
  const scroll = document.querySelector('.messages')!
  Object.defineProperty(scroll, 'scrollHeight', { value: 700 })
  fire.scroll(scroll)
  state([{ ...peer, unread: 0, messages: [{ ...peer.messages[0]!, mine: true, pending: true }] }])
  expect(s.getByLabelText('等待发送')).toBeTruthy()
})

it('pages recent history, copies, quotes and replies to the right encrypted message', async () => {
  const messages = Array.from({ length: 51 }, (_, i) => ({
    mine: i % 2 === 0,
    text: 'm' + i,
    id: 'id' + i,
    time: 1000 + i,
    replyTo: i ? 'id' + (i - 1) : undefined,
  }))
  view()
  state([{ ...peer, messages }])
  fire.click(s.getByTestId('peer'))
  expect(s.getByText('回复了一条较早的消息')).toBeTruthy()
  click('加载更早的消息')
  expect(s.queryByText('回复了一条较早的消息')).toBeNull()
  const action = (name: string) => fire.click(s.getAllByRole('button', { name })[1]!)
  action('回复')
  click('取消回复')
  vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(Error())
  action('复制')
  await s.findByText('复制失败')
  action('回复')
  await act(async () => send('quoted'))
  expect(direct.send).toHaveBeenCalledWith(peer.pubkey, 'quoted', 'id1')
  vi.useFakeTimers()
  try {
    await act(async () => action('复制'))
    expect(s.getByText('已复制')).toBeTruthy()
    act(() => vi.advanceTimersByTime(2600))
    expect(s.queryByText('已复制')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})
