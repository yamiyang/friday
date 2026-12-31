// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { Direct, DirectState } from '../src/direct'
import { Sidebar, type SidebarProps } from '../src/components/Sidebar'
import { Avatar, avatarUrl } from '../src/components/Avatar'
import { daysBetween, dayLabel, listTime, previewText, shortNpub, clock } from '../src/lib/format'

afterEach(cleanup)

const now = new Date(2026, 9, 29, 15, 30)
const pubkey = 'b'.repeat(64)
const peer: DirectState['peers'][number] = {
  pubkey,
  name: 'Alice',
  request: false,
  unread: 0,
  messages: [
    { id: '1', text: '**First**', mine: false, time: now.getTime() },
    {
      id: '2',
      text: '**Second** [line](https://example.invalid)',
      mine: true,
      time: now.getTime(),
    },
  ],
}
function props(peers: DirectState['peers'] = []): SidebarProps {
  return {
    direct: { name: 'Bob', identity: { pubkey: 'a'.repeat(64) } } as Direct,
    snapshot: { peers, connected: true },
    now,
    selectedId: 'default',
    onSelect: vi.fn(),
    onSettings: vi.fn(),
    onNew: vi.fn(),
    agents: [{ id: 'default', name: 'Friday', connected: false, busy: false }],
  }
}

it('keeps the original sidebar structure and renders the Agent roster ahead of private conversations', () => {
  const input = props([peer])
  render(<Sidebar {...input} />)
  const buttons = within(screen.getByRole('navigation', { name: '会话列表' })).getAllByRole(
    'button',
  )
  expect(buttons).toEqual([screen.getByTestId('agent'), screen.getByTestId('peer')])
  const agent = buttons[0]!
  expect(agent.className).toBe('conv active')
  expect(agent.querySelector('img')?.getAttribute('src')).toBe(avatarUrl('friday-agent'))
  expect(agent.querySelector('.conv-title')?.textContent).toBe('Friday')
  expect(agent.querySelector('.conv-preview')?.textContent).toBe('未连接')
  expect(buttons[1]!.querySelector('.conv-preview')?.textContent).toBe('我：Second line')
  expect(buttons[1]!.querySelector('.conv-time')?.textContent).toBe('15:30')
  expect(screen.getByTestId('profile').textContent).toBe('Bob')
  expect(screen.getByLabelText('已连接').className).toBe('conn-dot conn-online')
  fireEvent.click(screen.getByRole('button', { name: '我的资料与设置' }))
  fireEvent.click(screen.getByRole('button', { name: '新建聊天' }))
  fireEvent.click(buttons[1]!)
  fireEvent.click(agent)
  expect(input.onSettings).toHaveBeenCalledOnce()
  expect(input.onNew).toHaveBeenCalledOnce()
  expect(input.onSelect).toHaveBeenNthCalledWith(1, pubkey)
  expect(input.onSelect).toHaveBeenNthCalledWith(2, 'default')
})

it('searches names and only the latest message, preserving requests and empty contacts', () => {
  const input = props([
    { ...peer, request: true, messages: peer.messages.slice(0, 1) },
    { ...peer, name: 'Carol', pubkey: 'c'.repeat(64), messages: [] },
  ])
  input.snapshot.connected = false
  const { rerender } = render(
    <Sidebar
      {...input}
      selectedId={pubkey}
      agents={[{ ...input.agents[0]!, connected: true, lastPrompt: '**Build** now' }]}
    />,
  )
  expect(screen.getByLabelText('离线').className).toBe('conn-dot conn-offline')
  expect(screen.getByText('陌生人').className).toBe('badge tone-warning')
  expect(screen.getByText('First')).toBeTruthy()
  expect(screen.getByText('我：Build now')).toBeTruthy()
  const search = screen.getByRole('searchbox', { name: '搜索会话' })
  const find = (value: string) => fireEvent.change(search, { target: { value } })
  find(' fIRst ')
  expect(screen.getByTestId('peer').className).toBe('conv active')
  expect(screen.queryByTestId('agent')).toBeNull()
  find('CAROL')
  expect(screen.getByText('Carol')).toBeTruthy()
  expect(screen.getByTestId('peer').querySelector('.conv-time')?.textContent).toBe('')
  find('unknown')
  expect(screen.getByText('没有匹配的会话')).toBeTruthy()
  find('build')
  expect(screen.getByTestId('agent')).toBeTruthy()
  find('')
  rerender(<Sidebar {...input} agents={[{ ...input.agents[0]!, connected: true, busy: true }]} />)
  expect(screen.getByText('正在处理…')).toBeTruthy()
})

it('keeps the agent accessible before adding contacts and falls back to a public identifier', () => {
  const input = props()
  const direct = { ...input.direct, name: '' } as Direct
  render(<Sidebar {...input} agents={[{ ...input.agents[0]!, connected: true }]} direct={direct} />)
  expect(screen.getByTestId('profile').textContent).toBe(shortNpub(direct.identity.pubkey))
  expect(screen.getByText('已连接')).toBeTruthy()
  expect(screen.getByTestId('agent')).toBeTruthy()
  expect(screen.queryByTestId('peer')).toBeNull()
})

it('recovers from a failed local avatar when the contact changes', () => {
  const { container, rerender } = render(<Avatar />)
  const image = container.querySelector('img')!
  expect(image.width).toBe(32)
  fireEvent.error(image)
  expect(container.querySelector('img')).toBeNull()
  rerender(<Avatar seed="changed" />)
  expect(container.querySelector('img')?.src).toBe(avatarUrl('changed'))
})
describe('format', () => {
  const now = new Date(2026, 9, 29, 15, 30)
  const at = (...args: [number, number, number, number?, number?]) =>
    new Date(args[0], args[1], args[2], args[3] ?? 0, args[4] ?? 0).getTime() / 1000

  it('formats list times and day labels in local time', () => {
    expect(daysBetween(at(2026, 9, 29, 0, 1), now)).toBe(0)
    expect(clock(at(2026, 9, 29, 9, 5))).toBe('09:05')
    expect(listTime(at(2026, 9, 29, 9, 5), now)).toBe('09:05')
    expect(listTime(at(2026, 9, 28, 23), now)).toBe('昨天')
    expect(listTime(at(2026, 0, 2), now)).toBe('1月2日')
    expect(listTime(at(2025, 11, 31), now)).toBe('2025/12/31')
    expect(dayLabel(at(2026, 9, 29, 1), now)).toBe('今天')
    expect(dayLabel(at(2026, 9, 28, 1), now)).toBe('昨天')
    expect(dayLabel(at(2026, 2, 3), now)).toBe('2026年3月3日')
  })

  it('previews markdown as plain text', () => {
    expect(previewText('**hi** [link](http://x) ![p](http://i)\n- a\n1. b\n```js\nx\n```')).toBe(
      'hi link [图片] a b [代码]',
    )
    expect(previewText('x'.repeat(10), 5)).toBe('xxxx…')
    expect(shortNpub('ab'.repeat(32))).toMatch(/^npub1.{7}….{6}$/)
  })
})

it('uses one badge, status and selection path for every Agent, including a renamed first Agent', () => {
  const input = props()
  const agents = [
    { id: 'default', name: 'Rowan', connected: true, busy: false },
    { id: crypto.randomUUID(), name: 'Iris', connected: true, busy: false },
  ]
  const view = render(<Sidebar {...input} agents={agents} />)
  expect(screen.getAllByTestId('agent')).toHaveLength(2)
  for (const [index, row] of screen.getAllByTestId('agent').entries()) {
    expect(row.querySelector('.badge')?.textContent).toBe('Being')
    expect(row.querySelector('.conv-preview')?.textContent).toBe('已连接')
    expect(row.getAttribute('data-agent-id')).toBe(agents[index]!.id)
    fireEvent.click(row)
    expect(input.onSelect).toHaveBeenLastCalledWith(agents[index]!.id)
  }
  view.rerender(<Sidebar {...input} agents={[]} />)
  expect(screen.queryByTestId('agent')).toBeNull()
})
