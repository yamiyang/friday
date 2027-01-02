import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { canvasOf, one } from './canvas'
import { app, fakeDirect, leave, publish, type FakeDirect } from './fixture'

const now = Date.now()
const peer = {
  pubkey: 'b'.repeat(64), name: 'Alice', request: false, unread: 0,
  messages: [{ id: '1', text: 'hello', mine: false, time: now }],
}
let direct: FakeDirect
beforeEach(() => { direct = fakeDirect() })
afterEach(() => { leave(); vi.restoreAllMocks() })

it('opens rows from real canvas pointer clicks', async () => {
  const { chat } = app(direct)
  publish(direct, [peer])
  const row = await one('button', /^Alice，/)
  const box = row.element().getBoundingClientRect()
  const canvas = canvasOf('stage')
  const cb = canvas.getBoundingClientRect()
  await page.elementLocator(canvas).click({ force: true, position: { x: box.left + box.width / 2 - cb.left, y: box.top + box.height / 2 - cb.top } })
  await expect.poll(() => chat.value!.selected.value).toBe(peer.pubkey)
  const agent = await one('button', /^Friday，/)
  const ab = agent.element().getBoundingClientRect()
  await page.elementLocator(canvas).click({ force: true, position: { x: ab.left + ab.width / 2 - cb.left, y: ab.top + ab.height / 2 - cb.top } })
  await expect.poll(() => chat.value!.selected.value).toBe('agent')
})

it('renders one A2A session under each participant without duplicate ids and opens both', async () => {
  const { chat } = app(direct)
  chat.value!.personal.value = {
    sessions: true,
    agents: [
      { id: 'default', name: 'Friday', gender: '', persona: '' },
      { id: 'ivy', name: 'Ivy', gender: '', persona: '' },
    ],
    history: {},
  } as never
  chat.value!.unified.items.value = [
    {
      id: 'a2a:Friday:s1', kind: 'a2a', title: '共同话题',
      participants: [
        { kind: 'agent', id: 'default', name: 'Friday', principalId: 'self' },
        { kind: 'agent', id: 'ivy', name: 'Ivy', principalId: 'self' },
      ],
      members: [], lastMessage: 'hi', unread: 0, status: 'idle',
    },
  ]
  await expect.poll(() => document.querySelectorAll('button').length).toBeGreaterThan(0)
  const { all, click } = await import('./canvas')
  expect(all('button', '共同话题')).toHaveLength(0)
  await click('展开子会话', 0)
  await click('展开子会话', 0)
  await expect.poll(() => all('button', '共同话题')[0]?.getBoundingClientRect().height ?? 0).toBeGreaterThan(20)
  const subs = all('button', '共同话题')
  expect(subs).toHaveLength(2)
  const canvas = (await import('./canvas')).canvasOf('stage')
  const cb = canvas.getBoundingClientRect()
  for (const [index, el] of subs.entries()) {
    const box = el.getBoundingClientRect()
    await page.elementLocator(canvas).click({ force: true, position: { x: box.left + box.width / 2 - cb.left, y: box.top + box.height / 2 - cb.top } })
    await expect.poll(() => chat.value!.selectedUnified.value?.id).toBe('a2a:Friday:s1')
    await expect.poll(() => chat.value!.selectedUnified.value?.target).toEqual(
      index === 0 ? { id: 'default', name: 'Friday' } : { id: 'ivy', name: 'Ivy' },
    )
  }
  await click('收起子会话', 0)
  await expect.poll(() => all('button', '展开子会话')).toHaveLength(1)
  await click('收起子会话', 0)
  await expect.poll(() => all('button', '共同话题')).toHaveLength(0)
})
