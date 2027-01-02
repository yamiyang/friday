import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { absent, all, canvasOf, click, one, shown } from './canvas'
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
    {
      id: 'a2a:malformed', kind: 'a2a', title: '畸形话题',
      participants: [
        { kind: 'agent', id: 'default', name: 'Friday', principalId: 'self' },
        { kind: 'agent', id: 'ivy', name: 'Ivy', principalId: 'self' },
      ],
      members: [], lastMessage: 'hi', unread: 0, status: 'idle',
    },
    {
      id: 'a2a:Ivy:s1', kind: 'a2a', title: '重复话题',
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
  expect(all('button', '重复话题')).toHaveLength(0)
  await click('展开子会话', 0)
  await click('展开子会话', 0)
  await expect.poll(() => all('button', '共同话题')[0]?.getBoundingClientRect().height ?? 0).toBeGreaterThan(20)
  const subs = all('button', '共同话题')
  expect(subs).toHaveLength(2)
  expect(all('button', '畸形话题')).toHaveLength(2)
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

it('centers the compact toggle, keeps full-row clicks and indents child rows', async () => {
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
      id: 'a2a:Friday:s2',
      kind: 'a2a',
      title: '共同话题',
      participants: [
        { kind: 'agent', id: 'default', name: 'Friday', principalId: 'self' },
        { kind: 'agent', id: 'ivy', name: 'Ivy', principalId: 'self' },
      ],
      members: [],
      lastMessage: 'hi',
      unread: 0,
      status: 'idle',
    },
  ]
  await expect.poll(() => all('button', '展开子会话').length).toBe(2)
  const more = await one('button', '展开子会话', 0)
  const box = more.element().getBoundingClientRect()
  expect(box.height).toBeLessThanOrEqual(18)
  const canvas = canvasOf('stage')
  const ratio = canvas.width / canvas.clientWidth
  const ctx = canvas.getContext('2d')!
  const pixel = (x: number, y: number) => {
    const { data } = ctx.getImageData(Math.round(x * ratio), Math.round(y * ratio), 1, 1)
    return [data[0], data[1], data[2]].join()
  }
  const darkest = () => {
    const x0 = Math.round((box.left + box.width / 2 - 12) * ratio)
    const y0 = Math.round((box.top + box.height / 2 - 6) * ratio)
    const { data } = ctx.getImageData(x0, y0, Math.round(24 * ratio), Math.round(12 * ratio))
    let min = Infinity
    for (let i = 0; i < data.length; i += 4) min = Math.min(min, data[i]! + data[i + 1]! + data[i + 2]!)
    return min
  }
  const rightBefore = pixel(box.right - 6, box.top + box.height / 2)
  const before = darkest()
  await more.hover()
  await expect.poll(darkest).toBeLessThan(before)
  expect(pixel(box.right - 6, box.top + box.height / 2)).toBe(rightBefore)
  const cb = canvas.getBoundingClientRect()
  await page.elementLocator(canvas).click({
    force: true,
    position: { x: box.left + 4 - cb.left, y: box.top + box.height / 2 - cb.top },
  })
  await expect.poll(() => all('button', '共同话题').length).toBe(1)
  await expect
    .poll(() => all('button', '共同话题')[0]?.getBoundingClientRect().height ?? 0)
    .toBeGreaterThan(27)
  const sub = all('button', '共同话题')[0]!
  const subBox = sub.getBoundingClientRect()
  expect(subBox.height).toBeCloseTo(28, 0)
  const darkBounds = (box: DOMRect) => {
    const x0 = Math.round(box.left * ratio)
    const y0 = Math.round(box.top * ratio)
    const w = Math.round(box.width * ratio)
    const h = Math.round(box.height * ratio)
    const { data } = ctx.getImageData(x0, y0, w, h)
    let left = Infinity
    let right = -Infinity
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        if (data[i]! + data[i + 1]! + data[i + 2]! < 450) {
          left = Math.min(left, x)
          right = Math.max(right, x)
        }
      }
    return { left: left / ratio, right: right / ratio }
  }
  expect(darkBounds(subBox).left).toBeGreaterThanOrEqual(22)
  expect(darkBounds(subBox).left).toBeLessThanOrEqual(25)
  const close = await one('button', '收起子会话', 0)
  const closeBox = close.element().getBoundingClientRect()
  const closeInk = darkBounds(closeBox)
  expect(Math.abs((closeInk.left + closeInk.right) / 2 - closeBox.width / 2)).toBeLessThanOrEqual(1)
  const closeButton = (await one('button', '收起子会话', 0)).element() as HTMLElement
  closeButton.click()
  closeButton.click()
})

it('renders fallback actors, empty titles, unread child rows and larger groups', async () => {
  const { chat } = app(direct)
  chat.value!.personal.value = {
    sessions: true,
    agents: [{ id: 'default', name: 'Friday', gender: '', persona: '' }],
    history: {},
  } as never
  chat.value!.unified.items.value = [
    {
      id: 'a2a:Friday:fallback',
      kind: 'a2a',
      title: '',
      goal: 'G',
      participants: [
        { kind: 'agent', id: 'ghost', name: '', principalId: 'x' },
        { kind: 'human', id: 'guest', name: 'Guest', principalId: 'y' },
      ],
      members: [],
      lastMessage: '',
      unread: 2,
      status: 'idle',
    },
    {
      id: 'a2a:Friday:bare',
      kind: 'a2a',
      title: '空会话',
      goal: '',
      lastMessage: '',
      participants: [{ kind: 'agent', id: 'default', name: 'Friday', principalId: 'self' }],
      members: [],
      unread: 0,
      status: 'idle',
    },
    {
      id: 'group5',
      kind: 'group',
      title: '五人房',
      participants: ['a', 'b', 'c', 'd', 'e'].map((id) => ({
        kind: 'human',
        id,
        name: id,
        principalId: id,
      })),
      members: [],
      lastMessage: 'hi',
      unread: 0,
      status: 'idle',
    },
  ]
  await expect.poll(() => all('button', /^ghost，/).length).toBe(0)
  await expect.poll(() => all('button', /^Guest，/).length).toBe(0)
  await expect.poll(() => all('button', /being:/).length).toBe(0)
  await shown('button', /^五人房，/)
  while (all('button', '展开子会话').length) await click('展开子会话', 0)
  await shown('button', /^未命名会话，2 未读/)
  await shown('button', /^空会话/)
  await click(/^未命名会话，2 未读/)
  await expect.poll(() => chat.value!.selectedUnified.value?.id).toBe('a2a:Friday:fallback')
  await click('返回')
  await click(/^Friday，/)
  await expect.poll(() => chat.value!.selected.value).toBe('default')
})

it('cancels hover animation frames when unmounted', async () => {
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
      id: 'a2a:Friday:cleanup',
      kind: 'a2a',
      title: '话题',
      participants: [
        { kind: 'agent', id: 'default', name: 'Friday', principalId: 'self' },
        { kind: 'agent', id: 'ivy', name: 'Ivy', principalId: 'self' },
      ],
      members: [],
      lastMessage: 'hi',
      unread: 0,
      status: 'idle',
    },
  ]
  await expect.poll(() => all('button', '展开子会话').length).toBe(2)
  const more = await one('button', '展开子会话', 0)
  await more.hover()
  leave()
})

it('deduplicates A2A child sessions and skips observers', async () => {
  const { chat } = app(direct)
  chat.value!.personal.value = {
    sessions: true,
    agents: [{ id: 'default', name: 'Friday', gender: '', persona: '' }],
    history: {},
  } as never
  chat.value!.unified.items.value = [
    {
      id: 'a2a:Friday:room',
      kind: 'a2a',
      title: '房间',
      goal: '',
      participants: [
        { kind: 'agent', id: 'default', name: 'Friday', principalId: 'owner' },
        { kind: 'agent', id: 'default', name: 'Friday', principalId: 'owner' },
        { kind: 'agent', id: 'Friday', name: 'Friday', principalId: 'owner' },
        { kind: 'human', id: 'owner', name: 'Owner', principalId: 'owner' },
      ],
      members: [
        { actorId: 'default', role: 'participant' },
        { actorId: 'Friday', role: 'participant' },
        { actorId: 'owner', role: 'observer' },
      ],
      lastMessage: 'hi',
      unread: 0,
      status: 'idle',
    },
  ]
  await expect.poll(() => all('button', '展开子会话').length).toBe(1)
  await absent('button', /^Owner，/)
  await click('展开子会话', 0)
  await expect.poll(() => all('button', '房间').length).toBe(1)
})


it('matches being: prefixed actors to existing Being and peer rows without synthetic contacts', async () => {
  const { chat } = app(direct)
  publish(direct, [peer])
  chat.value!.personal.value = {
    sessions: true,
    agents: [{ id: 'default', name: 'Friday', gender: '', persona: '' }],
    history: {},
  } as never
  chat.value!.unified.items.value = [
    {
      id: 'a2a:Friday:prefix',
      kind: 'a2a',
      title: '前缀会话',
      participants: [
        { kind: 'agent', id: 'being:default', name: 'being:Friday', principalId: 'self' },
        { kind: 'agent', id: 'being:' + peer.pubkey, name: 'being:Alice', principalId: 'peer' },
        { kind: 'agent', id: 'Friday', name: 'Friday', principalId: 'self' },
        { kind: 'human', id: 'being:owner', name: 'being:Owner', principalId: 'owner' },
      ],
      members: [{ actorId: 'being:owner', role: 'observer' }],
      lastMessage: 'hi',
      unread: 0,
      status: 'idle',
    },
    {
      id: 'a2a:Friday:unknown',
      kind: 'a2a',
      title: '陌生会话',
      participants: [
        { kind: 'agent', id: 'being:ghost', name: 'being:Ghost', principalId: 'ghost' },
      ],
      members: [],
      lastMessage: 'hi',
      unread: 0,
      status: 'idle',
    },
  ]
  await expect.poll(() => all('button', '展开子会话').length).toBe(2)
  expect(all('button', /being:/)).toHaveLength(0)
  expect(all('button', /^Ghost，/)).toHaveLength(0)
  expect(all('button', /^Owner，/)).toHaveLength(0)
  while (all('button', '展开子会话').length) await click('展开子会话', 0)
  const prefixed = all('button', '前缀会话')
  expect(prefixed).toHaveLength(2)
  expect(all('button', '陌生会话')).toHaveLength(1)
  const canvas = canvasOf('stage')
  const cb = canvas.getBoundingClientRect()
  for (const [index, element] of prefixed.entries()) {
    const box = element.getBoundingClientRect()
    await page.elementLocator(canvas).click({
      force: true,
      position: { x: box.left + box.width / 2 - cb.left, y: box.top + box.height / 2 - cb.top },
    })
    await expect.poll(() => chat.value!.selectedUnified.value?.id).toBe('a2a:Friday:prefix')
    await expect.poll(() => chat.value!.selectedUnified.value?.target).toEqual(
      index === 0 ? { id: 'default', name: 'Friday' } : { id: peer.pubkey, name: 'Alice' },
    )
  }
  const unknown = all('button', '陌生会话')[0]!
  const ub = unknown.getBoundingClientRect()
  await page.elementLocator(canvas).click({
    force: true,
    position: { x: ub.left + ub.width / 2 - cb.left, y: ub.top + ub.height / 2 - cb.top },
  })
  await expect.poll(() => chat.value!.selectedUnified.value?.id).toBe('a2a:Friday:unknown')
  await expect.poll(() => chat.value!.selectedUnified.value?.target).toEqual({
    id: 'default',
    name: 'Friday',
  })
})


it('keeps local sessions off the top level and nests extras under their Being', async () => {
  const { chat } = app(direct)
  publish(direct, [peer])
  chat.value!.personal.value = {
    sessions: true,
    agents: [
      { id: 'default', name: 'Friday', gender: '', persona: '' },
      { id: 'xing', name: '星期五', gender: '', persona: '' },
    ],
    history: {},
  } as never
  chat.value!.selected.value = 'xing'
  chat.value!.selectedSession.value = 's1'
  const local = (agent: string, name: string, session: string, title: string, text: string) => ({
    id: `local:${agent}:${session}`,
    kind: 'human' as const,
    title,
    goal: '',
    participants: [
      { kind: 'human' as const, id: 'self', principalId: 'self', name: '我' },
      { kind: 'agent' as const, id: agent, principalId: 'self', name },
    ],
    members: [],
    lastMessage: text,
    unread: 0,
    status: 'idle' as const,
  })
  chat.value!.unified.items.value = [
    local('xing', '星期五', 's1', '你好', '你好'),
    local('xing', '星期五', 's2', '第二段', '第二段'),
    local('xing', '星期五', 's4', '', '只有预览'),
    { ...local('xing', '星期五', 's5', '', ''), goal: '目标' },
    local('xing', '星期五', 's6', '空预览', ''),
    local('default', 'Friday', 's3', '旧话题', '旧消息'),
    {
      id: 'session:remote',
      kind: 'human',
      title: '远端会话',
      goal: '',
      participants: [{ kind: 'human', id: 'remote', principalId: 'remote', name: '远端' }],
      members: [],
      lastMessage: '远端消息',
      unread: 0,
      status: 'idle',
    },
    {
      id: 'session:remote-agent',
      kind: 'human',
      title: '远端 Being 会话',
      goal: '',
      participants: [{ kind: 'agent', id: 'remote-agent', principalId: 'remote', name: '远端 Being' }],
      members: [],
      lastMessage: '远端消息',
      unread: 0,
      status: 'idle',
    },
    {
      id: 'group:abc',
      kind: 'group',
      title: '读书会',
      goal: '',
      participants: [
        { kind: 'human', id: 'self', principalId: 'self', name: '我' },
        { kind: 'agent', id: 'default', principalId: 'self', name: 'Friday' },
      ],
      members: [],
      lastMessage: '群消息',
      unread: 0,
      status: 'idle',
    },
  ]
  await expect.poll(() => all('button', '展开子会话').length).toBe(2)
  // Top-level: one Alice (contact), two Beings, one group. No local session rows.
  expect(all('button', /^Alice，/)).toHaveLength(1)
  expect(all('button', /^Friday，/)).toHaveLength(1)
  expect(all('button', /^星期五，/)).toHaveLength(1)
  expect(all('button', /^读书会，/)).toHaveLength(1)
  expect(all('button', /^远端会话，/)).toHaveLength(1)
  expect(all('button', /^远端 Being 会话，/)).toHaveLength(1)
  for (const title of ['你好', '第二段', '旧话题', '只有预览', '未命名会话']) {
    expect(all('button', new RegExp('^' + title + '，'))).toHaveLength(0)
    if (title !== '空预览') expect(all('button', title)).toHaveLength(0)
  }
  await click('展开子会话', 0)
  await shown('button', '旧话题')
  await click('展开子会话', 0)
  await shown('button', '第二段')
  await shown('button', '只有预览')
  await shown('button', '未命名会话')
  await shown('button', '空预览')
  // The currently selected local session is represented by its Being row, not as a child.
  expect(all('button', '你好')).toHaveLength(0)
  await click('第二段')
  await expect.poll(() => chat.value!.selected.value).toBe('xing')
  await expect.poll(() => chat.value!.selectedSession.value).toBe('s2')
  expect(all('button', /^第二段，/)).toHaveLength(0)
})
