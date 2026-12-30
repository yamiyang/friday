// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent as fire,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { createIdentity } from '@friday/core'
import { App } from '../src/App'
import { Collaboration } from '../src/Room'
import type { Direct } from '../src/direct'
import type { PersonalState } from '../src/personal'
import type { Discussion } from '../src/collaboration'

const primary = {
  id: 'default' as const,
  name: '小安',
  gender: 'private-gender',
  persona: 'private-persona',
  memory: 'private-note',
  skills: ['private-skill'],
  mcp: ['private-server'],
}
const peer = { ...primary, id: crypto.randomUUID(), name: '北北' }
const model = { baseURL: 'https://model.invalid', model: 'fixture' }
const state = { model, agents: [primary, peer] }
const direct = {
  identity: createIdentity().identity,
  name: 'User',
  start: async () => {},
  stop: vi.fn(),
} as unknown as Direct
const http = vi.fn<typeof fetch>()
const write = vi.fn()
const dialog = () => screen.getByRole('dialog', { name: '协作讨论' })
const click = (name: string) => fire.click(screen.getByRole('button', { name }))
const start = () => click('开始讨论')
const field = (id: string) => screen.getByTestId('collaboration-' + id) as HTMLInputElement
const edit = (id: string, value: string) => fire.change(field(id), { target: { value } })
const submit = () => field('start')
function setup(data: PersonalState = state) {
  const onCreate = vi.fn(),
    onConfigure = vi.fn(),
    onClose = vi.fn()
  const props = { state: data, onCreate, onConfigure, onClose }
  const screen = render(<Collaboration {...props} visible />)
  return {
    onCreate,
    onConfigure,
    onClose,
    hide: () => screen.rerender(<Collaboration {...props} visible={false} />),
    show: () => screen.rerender(<Collaboration {...props} visible />),
  }
}
function response(body: BodyInit) {
  return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } })
}
function completed(_url: unknown, init?: RequestInit) {
  const { id, members, budget } = JSON.parse(String(init!.body)) as Discussion
  const [first, second] = members
  const events: object[] = [{ type: 'start', id, budget }]
  function pair(stage: string, agent: string, text?: string, target?: string) {
    events.push(
      { type: 'working', stage, agent, target },
      { type: text ? 'post' : 'pass', stage, agent, text, target },
    )
  }
  pair('proposal', first!.id, '**我的观点** ![image](https://example.invalid/tracker)')
  pair('proposal', second!.id, '再看预算')
  if (budget > 3) pair('review', second!.id, undefined, first!.id)
  pair('summary', first!.id, '**最终方案**')
  events.push({ type: 'done', calls: budget, used: 121 })
  return Promise.resolve(response(events.map((e) => JSON.stringify(e)).join('\n')))
}
function stall() {
  const cancel = vi.fn()
  http.mockImplementationOnce(async (_, init) => {
    const { id, members, budget } = JSON.parse(String(init!.body)) as Discussion
    return response(
      new ReadableStream({
        start(c) {
          const frames = [
            { type: 'start', id, budget },
            { type: 'working', stage: 'proposal', agent: members[0]!.id },
          ]
          c.enqueue(new TextEncoder().encode(frames.map((e) => JSON.stringify(e) + '\n').join('')))
        },
        cancel,
      }),
    )
  })
  return cancel
}
beforeEach(() => {
  vi.stubGlobal('fetch', http)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } })
})
afterEach(() => {
  cleanup()
  document.querySelector('meta[name=friday-mode]')?.remove()
  vi.unstubAllGlobals()
  http.mockReset()
  write.mockReset()
  localStorage.clear()
})

it('opens via personal new chat, picks a moderator, sends only public fields and preserves the room until cleared', async () => {
  document.head.innerHTML = '<meta name="friday-mode" content="personal">'
  http.mockResolvedValueOnce(Response.json(state)).mockImplementationOnce(completed)
  render(<App direct={direct} reload={vi.fn()} />)
  await screen.findAllByTestId('agent')
  fire.click(screen.getAllByRole('button', { name: '新建聊天' })[0]!)
  click('协作讨论')
  expect(dialog().textContent).toContain('长期记忆')
  expect(dialog().textContent).toContain('临时角色')
  expect(dialog().textContent).toContain('公开')
  expect(dialog().textContent).not.toContain('对所有成员公开')
  expect(dialog().textContent).toContain('不调用工具')
  expect(submit().disabled).toBe(true)
  expect(field('topic').maxLength).toBe(3000)
  const roles = screen.getAllByTestId('collaboration-role') as HTMLInputElement[]
  expect(roles.map((r) => [r.value, r.maxLength])).toEqual([
    ['', 240],
    ['', 240],
  ])
  edit('topic', '  讨论预算  ')
  edit('summary', peer.id)
  edit('budget', '4')
  fire.change(roles[1]!, { target: { value: ' 主持人 ' } })
  expect(dialog().textContent).toContain('2 次提案')
  expect(dialog().textContent).toContain('1 次互评')
  start()
  await screen.findByText('讨论结束')
  const [url, init] = http.mock.calls[1]!
  expect(url).toBe('/local/v1/collaborate')
  expect(JSON.parse(String(init!.body))).toEqual({
    id: expect.any(String),
    topic: '讨论预算',
    budget: 4,
    members: [
      { id: peer.id, role: '主持人' },
      { id: primary.id, role: '' },
    ],
  })
  expect(screen.getByText('我的观点').tagName).toBe('STRONG')
  expect(screen.getByText('本轮未发言')).toBeTruthy()
  expect(screen.getByText('再看预算')).toBeTruthy()
  expect(dialog().textContent).toContain('输出约 121 tokens')
  expect(dialog().querySelector('img[src^=https]')).toBeNull()
  expect(within(field('final')).getByText('最终方案')).toBeTruthy()
  expect(field('final').textContent).toContain(peer.name)
  await act(async () => click('复制总结'))
  expect(write).toHaveBeenCalledWith('**最终方案**')
  click('关闭')
  fire.click(screen.getAllByRole('button', { name: '新建聊天' })[0]!)
  click('协作讨论')
  expect(field('result').textContent).toContain('最终方案')
  expect(JSON.stringify(localStorage)).not.toContain('最终方案')
  click('新讨论')
  expect(field('topic').value).toBe('')
  expect(screen.queryByTestId('collaboration-result')).toBeNull()
})
it('never offers collaboration in relay-only mode', () => {
  render(<App direct={direct} reload={vi.fn()} />)
  fire.click(screen.getAllByRole('button', { name: '新建聊天' })[0]!)
  expect(screen.queryByRole('button', { name: '协作讨论' })).toBeNull()
})
it.each([false, true])(
  'routes missing setup to the appropriate settings view %s',
  async (hasModel) => {
    document.head.innerHTML = '<meta name="friday-mode" content="personal">'
    http.mockResolvedValueOnce(Response.json({ model: hasModel ? model : null, agents: [primary] }))
    render(<App direct={direct} reload={vi.fn()} />)
    await screen.findAllByTestId('agent')
    if (!hasModel) click('关闭')
    fire.click(screen.getAllByRole('button', { name: '新建聊天' })[0]!)
    click('协作讨论')
    click(hasModel ? '新建 Agent' : '配置模型')
    expect(screen.getByTestId(hasModel ? 'agent-name' : 'base-url')).toBeTruthy()
    expect(http).toHaveBeenCalledOnce()
  },
)
it('enforces 2–5 agents and keeps summaries assigned to a selected member', () => {
  const participants = Array.from({ length: 5 }, (_, i) => ({
    ...peer,
    id: crypto.randomUUID(),
    name: 'Friend ' + i,
  }))
  setup({ model, agents: [primary, ...participants] })
  const check = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement
  expect(field('summary').value).toBe('default')
  expect([field('budget').min, field('budget').max]).toEqual(['3', '5'])
  edit('topic', 'test')
  fire.click(check(primary.name))
  expect(submit().disabled).toBe(true)
  expect(screen.queryByTestId('collaboration-summary')).toBeNull()
  fire.click(check('Friend 0'))
  expect(submit().disabled).toBe(true)
  fire.submit(submit().closest('form')!)
  expect(http).not.toHaveBeenCalled()
  for (const friend of participants) fire.click(check(friend.name))
  expect(field('summary').value).toBe(participants[0]!.id)
  expect(check(primary.name).disabled).toBe(true)
  expect(submit().disabled).toBe(false)
  expect([field('budget').min, field('budget').max]).toEqual(['6', '11'])
})
it('stops an active discussion, retains edits for retry, and sends a fresh id', async () => {
  const cancel = stall()
  http.mockImplementationOnce(completed)
  setup()
  edit('topic', '继续讨论')
  start()
  await screen.findByText('思考中…')
  click('停止讨论')
  await screen.findByText('已停止讨论')
  expect(cancel).toHaveBeenCalled()
  expect(field('result').textContent).toContain('已中止')
  click('调整重试')
  expect(field('topic').value).toBe('继续讨论')
  start()
  await screen.findByText('讨论结束')
  const ids = http.mock.calls.map(([, init]) => JSON.parse(String(init!.body)).id)
  expect(ids[0]).not.toBe(ids[1])
})
it('aborts on closing an active room and preserves its stopped timeline', async () => {
  const cancel = stall()
  const room = setup()
  edit('topic', '讨论')
  start()
  await screen.findByText('思考中…')
  room.hide()
  await waitFor(() => expect(cancel).toHaveBeenCalledOnce())
  room.show()
  await screen.findByText('已停止讨论')
})
it('displays an actionable conflict without exposing response details', async () => {
  http.mockResolvedValueOnce(new Response('private', { status: 409 }))
  setup()
  edit('topic', '讨论')
  start()
  await screen.findByText(/已有讨论进行中/)
  expect(dialog().textContent).not.toContain('private')
})

it('does not resurrect Friday in an empty roster', () => {
  const { onCreate } = setup({ model, agents: [] })
  expect(dialog().textContent).not.toContain('Friday')
  expect(dialog().textContent).toContain('至少')
  click('新建 Agent')
  expect(onCreate).toHaveBeenCalledOnce()
  expect(http).not.toHaveBeenCalled()
})
it('can host a discussion after the first Agent was deleted', () => {
  const guest = { ...peer, id: crypto.randomUUID(), name: '小草' }
  setup({ model, agents: [peer, guest] })
  expect(screen.getAllByRole('checkbox')).toHaveLength(2)
  expect(field('summary').value).toEqual(peer.id)
  expect(dialog().textContent).not.toContain('Friday')
  expect(dialog().textContent).not.toContain('虚拟好友')
})
