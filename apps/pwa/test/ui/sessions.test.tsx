import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import {
  absent,
  canvasOf,
  click,
  count,
  fill,
  gone,
  holds,
  one,
  press,
  see,
  shown,
} from './canvas'
import { sessionColors } from '../../src/lib/message-style'
import { dark } from '../../src/theme'
import {
  app,
  deferred,
  fakeDirect,
  leave,
  leavePersonalMode,
  openRow,
  personalMode,
  stubFetch,
  type FakeDirect,
} from './fixture'
import { runAgent } from '../../src/conversation/agent'

vi.mock('../../src/conversation/agent', async (original) => ({
  ...(await original<typeof import('../../src/conversation/agent')>()),
  approve: vi.fn(),
  attachAgent: vi.fn(),
  probe: vi.fn(),
  runAgent: vi.fn(),
  stopAgent: vi.fn(),
}))

const friday = { id: 'default', name: 'Friday', gender: '', persona: '', model: 'm' }
const now = 1700000000000
const http = vi.fn<typeof fetch>()
let direct: FakeDirect

const summary = {
  id: 'a2a:Friday:room-1',
  kind: 'group',
  title: '项目房间',
  goal: '发布 Phase 1',
  participants: [
    { kind: 'human', id: 'self', principalId: 'self', name: '我' },
    { kind: 'agent', id: 'Friday', principalId: 'owner', name: 'Friday' },
    { kind: 'agent', id: 'Ivy', principalId: 'other', name: 'Ivy' },
  ],
  members: [
    { actorId: 'Friday', role: 'participant' },
    { actorId: 'Ivy', role: 'participant' },
    { actorId: 'owner', role: 'observer' },
  ],
  lastMessage: '最新消息',
  unread: 2,
  status: 'running',
  nextCheckAt: now + 60_000,
  interest: 0.4,
  relevance: 0.8,
}
const messages = [
  {
    id: 'm1',
    senderId: 'Ivy',
    senderName: 'Ivy',
    senderKind: 'agent',
    role: 'assistant',
    text: '来自 Ivy 的消息',
    at: now,
  },
  {
    id: 'm2',
    senderId: 'owner',
    senderName: 'Owner',
    senderKind: 'human',
    role: 'user',
    text: 'owner 的插话',
    at: now + 1000,
  },
]

async function imageFile() {
  const canvas = document.createElement('canvas')
  canvas.width = 4
  canvas.height = 4
  canvas.getContext('2d')!.fillRect(0, 0, 4, 4)
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), 'image/png'))
  return new File([blob], 'pic.png', { type: 'image/png' })
}
function transfer(files: File[]) {
  const data = new DataTransfer()
  for (const file of files) data.items.add(file)
  return data
}
function dispatchPaste(dataTransfer: DataTransfer) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: dataTransfer })
  window.dispatchEvent(event)
}
const payloads = () => http.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
async function bootPersonal(
  items: unknown[] = [summary],
  history: Record<string, unknown> = {},
  agents: unknown[] = [friday],
) {
  personalMode()
  http.mockResolvedValueOnce(
    Response.json({ sessions: true, agents, history }),
  )
  http.mockResolvedValueOnce(Response.json({ items }))
  const shell = app(direct)
  await vi.waitFor(() => expect(shell.chat.value).toBeDefined())
  return shell
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  direct = fakeDirect()
  stubFetch(http)
  vi.mocked(runAgent).mockResolvedValue(undefined as never)
})
afterEach(() => {
  leave()
  leavePersonalMode()
  dark.value = false
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('shows generic server sessions and lets the owner read, stop and interject', async () => {
  await bootPersonal()
  await shown('button', /^项目房间，我、Friday、Ivy，发布 Phase 1，最新消息，2 未读，进行中$/)
  await fill('搜索会话', '发布')
  await shown('button', /^项目房间，/)
  await fill('搜索会话', '')

  http.mockResolvedValueOnce(Response.json({ messages }))
  await click(/^项目房间，/)
  await see('来自 Ivy 的消息')
  await see('owner 的插话')
  await see('Owner（owner）')
  await absent('button', '清理')
  expect(payloads().at(-1)).toEqual({ op: 'read', session: summary.id })

  http.mockResolvedValueOnce(Response.json({ ok: true }))
  http.mockResolvedValueOnce(Response.json({ messages }))
  await click('停止')
  await vi.waitFor(() =>
    expect(payloads()).toContainEqual({ op: 'stop', session: summary.id }),
  )
  await see('来自 Ivy 的消息')

  await fill('消息', ' 请继续 ')
  http.mockResolvedValueOnce(Response.json({ ok: true }))
  http.mockResolvedValueOnce(Response.json({ messages }))
  await press('{Enter}')
  await vi.waitFor(() =>
    expect(payloads()).toContainEqual({
      op: 'interject',
      session: summary.id,
      text: '请继续',
    }),
  )
  await see('来自 Ivy 的消息')
  await fill('消息', ' 被拒绝 ')
  http.mockResolvedValueOnce(Response.json({ ok: false }))
  await press('{Enter}')
  await vi.waitFor(() =>
    expect(payloads()).toContainEqual({
      op: 'interject',
      session: summary.id,
      text: '被拒绝',
    }),
  )
  await see('来自 Ivy 的消息')
  await click('返回')
  await see('选择一个会话开始聊天')
})

it('shows loading, failure, retry, empty and action failures in the generic transcript', async () => {
  await bootPersonal()
  const pending = deferred<Response>()
  http.mockReturnValueOnce(pending.promise)
  await click(/^项目房间，/)
  await see('正在读取会话…')
  pending.resolve(Response.json({ messages: [] }))
  await see('暂无消息')

  http.mockResolvedValueOnce(Response.json({ error: 'x' }, { status: 503 }))
  await click('返回')
  await click(/^项目房间，/)
  await see('无法读取会话。')
  http.mockResolvedValueOnce(Response.json({ messages }))
  await click('重试')
  await see('来自 Ivy 的消息')

  http.mockResolvedValueOnce(Response.json({ error: 'x' }, { status: 503 }))
  await click('停止')
  await see('停止失败')

  await fill('消息', 'note')
  http.mockResolvedValueOnce(Response.json({ error: 'x' }, { status: 503 }))
  await press('{Enter}')
  await see('插话失败')
})

it('lists additional personal Being sessions and opens their own transcript', async () => {
  const extra = crypto.randomUUID()
  const sessionId = crypto.randomUUID()
  const local = {
    id: `local:default:${extra}`,
    kind: 'human',
    title: '旧话题',
    goal: '回顾',
    participants: [
      { kind: 'human', id: 'self', principalId: 'self', name: '我' },
      { kind: 'agent', id: 'default', principalId: 'self', name: 'Friday' },
    ],
    lastMessage: '旧消息',
    unread: 0,
    status: 'idle',
  }
  const latest = crypto.randomUUID()
  await bootPersonal([local], {
    default: { session: latest, preview: '最新话题', updatedAt: 1700000010 },
  })
  await shown('button', /^Friday，/)
  await absent('button', /^旧话题，/)
  await shown('button', '展开子会话')
  await click('展开子会话', 0)
  await shown('button', '旧话题')
  http.mockResolvedValueOnce(
    Response.json({
      messages: [
        {
          id: crypto.randomUUID(),
          turnId: crypto.randomUUID(),
          sessionId: extra,
          senderId: 'self',
          content: '旧问题',
          createdAt: 1700000000,
          status: 'completed',
        },
        {
          id: crypto.randomUUID(),
          turnId: crypto.randomUUID(),
          sessionId: extra,
          senderId: 'default',
          content: '旧回答',
          createdAt: 1700000001,
          status: 'completed',
        },
      ],
    }),
  )
  await click('旧话题')
  await see('旧回答')
  expect(payloads()).toContainEqual({ agent: 'default', op: 'read', session: extra })
  http.mockResolvedValueOnce(
    Response.json({
      messages: [
        {
          id: crypto.randomUUID(),
          turnId: crypto.randomUUID(),
          sessionId: latest,
          senderId: 'default',
          content: '最新回答',
          createdAt: 1700000010,
          status: 'completed',
        },
      ],
    }),
  )
  await openRow('Friday')
  await see('最新回答')
  expect(payloads()).toContainEqual({ agent: 'default', op: 'read', session: latest })
})

it('keeps direct peer sessions separate in the sidebar, transcript, draft and send target', async () => {
  const peer = {
    pubkey: 'b'.repeat(64),
    name: 'Alice',
    request: false,
    unread: 0,
    sessions: [
      { id: 'default', title: 'Alice', createdAt: 0, unread: 0 },
      { id: 'trip', title: '旅行', createdAt: now },
      { id: 'empty', title: '空会话', createdAt: now },
    ],
    messages: [
      { id: '1', text: '默认话题', mine: false, time: now, session: 'default' },
      { id: '2', text: '旅行话题', mine: true, time: now + 1000, session: 'trip' },
    ],
  }
  const shell = app(direct)
  direct.start.mock.calls[0]![0]({ connected: true, peers: [peer] })
  await shown('button', /^Alice，/)
  await shown('button', /^旅行，Alice，我：旅行话题$/)
  await shown('button', /^空会话，Alice，新会话$/)
  await fill('搜索会话', '旅行')
  await shown('button', /^旅行，/)
  await shown('button', /^Alice，/)
  await fill('搜索会话', '')

  await openRow('Alice')
  await see('默认话题')
  await gone('旅行话题')
  await fill('消息', '默认草稿')

  await click(/^旅行，/)
  await see('旅行话题')
  await holds('消息', '')
  await fill('消息', '旅行草稿')
  await vi.waitFor(() => expect(shell.chat.value).toBeDefined())
  await click('新对话')
  await vi.waitFor(() =>
    expect(direct.newSession).toHaveBeenCalledWith(peer.pubkey),
  )
  await holds('消息', '')

  await openRow('Alice')
  await holds('消息', '默认草稿')
  await fill('消息', 'hello')
  await press('{Enter}')
  await vi.waitFor(() =>
    expect(direct.send).toHaveBeenCalledWith(peer.pubkey, 'hello', undefined),
  )

  await click(/^旅行，/)
  await fill('消息', 'hello trip')
  await press('{Enter}')
  await vi.waitFor(() =>
    expect(direct.send).toHaveBeenCalledWith(peer.pubkey, 'hello trip', undefined, undefined, 'trip'),
  )

  const imageId = '11111111-1111-4111-8111-111111111111'
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      if (input === '/local/v1/images') return Response.json({ id: imageId })
      if (input === '/local/v1/images/claim') return Response.json({ claimed: 1 })
      return new Response('no', { status: 404 })
    }),
  )
  dispatchPaste(transfer([await imageFile()]))
  await see('已就绪')
  await fill('消息', 'pic')
  await press('{Enter}')
  await vi.waitFor(() =>
    expect(direct.send).toHaveBeenCalledWith(
      peer.pubkey,
      'pic',
      undefined,
      expect.any(Array),
      'trip',
    ),
  )
})

it('uses the generic session row badge for unread and quiet sessions', async () => {
  const quiet = {
    ...summary,
    id: 'a2a:Friday:quiet',
    title: '安静房间',
    unread: 0,
    status: 'idle',
    nextCheckAt: undefined,
    lastMessage: '',
  }
  const named = {
    ...quiet,
    id: 'a2a:Friday:blank',
    title: '',
    goal: undefined,
    participants: [],
  }
  const blank = { ...named, id: 'a2a:Friday:blank2', participants: [{ kind: 'human', id: 'self', name: '我', principalId: 'self' }] }
  await bootPersonal([quiet, named, blank])
  await shown('button', /^安静房间，我、Friday、Ivy，发布 Phase 1，空闲$/)
  await shown('button', /^我，我，空闲$/)
  await shown('button', /^会话，空闲$/)
  http.mockResolvedValueOnce(Response.json({ messages: [] }))
  await click(/^安静房间，/)
  await see('暂无消息')
})


it('ignores late session read results after leaving the view', async () => {
  await bootPersonal()
  const first = deferred<Response>()
  http.mockReturnValueOnce(first.promise)
  await click(/^项目房间，/)
  await see('正在读取会话…')
  await click('返回')
  first.resolve(Response.json({ messages }))
  await vi.waitFor(() => expect(http.mock.calls.length).toBe(3))

  const second = deferred<Response>()
  http.mockReturnValueOnce(second.promise)
  await click(/^项目房间，/)
  await see('正在读取会话…')
  await click('返回')
  second.reject(Error('late failure'))
  await new Promise((resolve) => setTimeout(resolve, 0))
})

it('refreshes sessions after personal updates and sends', async () => {
  const shell = await bootPersonal([])
  const chat = shell.chat.value!
  http.mockResolvedValueOnce(Response.json({ items: [summary] }))
  chat.update({ sessions: true, agents: [friday] })
  await vi.waitFor(() =>
    expect(http.mock.calls.filter(([url]) => url === '/local/v1/sessions')).toHaveLength(2),
  )
  await vi.waitFor(() => expect(chat.selected.value).toBe('default'))
  http.mockResolvedValueOnce(Response.json({ messages: [] }))
  await openRow('Friday')
  await fill('消息', 'hello sessions')
  http.mockResolvedValueOnce(Response.json({ items: [] }))
  await press('{Enter}')
  await vi.waitFor(() =>
    expect(http.mock.calls.filter(([url]) => url === '/local/v1/sessions')).toHaveLength(3),
  )
})


it('collapses A2A child sessions by default and targets the parent actor for owner messages', async () => {
  const other = { id: crypto.randomUUID(), name: 'Other', gender: '', persona: '', model: 'm' }
  const a2a = {
    id: 'a2a:Friday:sub1',
    kind: 'a2a',
    title: '子会话',
    participants: [
      { kind: 'agent', id: 'default', name: 'Friday', principalId: 'owner' },
      { kind: 'agent', id: 'ivy', name: 'Ivy', principalId: 'other' },
    ],
    members: [],
    lastMessage: '子消息',
    unread: 0,
    status: 'idle',
  }
  const shell = await bootPersonal([a2a], {}, [friday, other])
  const chat = shell.chat.value!
  await count('button', 'Ivy，Being', 0)
  await count('button', '子会话', 0)
  await count('button', '展开子会话', 1)
  await click('展开子会话', 0)
  await shown('button', '子会话')
  const thread = [
    { id: 'a1', senderId: 'owner', senderName: 'Owner', senderKind: 'human', role: 'user', text: '问 Friday', to: 'default', at: now },
    { id: 'a2', senderId: 'default', senderName: 'Friday', senderKind: 'agent', role: 'assistant', text: '回复 owner', to: 'self', at: now + 1 },
    { id: 'a3', senderId: 'ivy', senderName: 'Ivy', senderKind: 'agent', role: 'assistant', text: '正常消息', at: now + 2 },
  ]
  http.mockResolvedValueOnce(Response.json({ messages: thread }))
  await click('子会话')
  await see('你 → Friday')
  await see('Friday → 你')
  await see('Ivy')
  expect(chat.selectedUnified.value?.target).toEqual({ id: 'default', name: 'Friday' })
  http.mockResolvedValueOnce(Response.json({ ok: true }))
  http.mockResolvedValueOnce(Response.json({ messages: thread }))
  await fill('消息', 'hello Friday')
  await press('{Enter}')
  await vi.waitFor(() =>
    expect(payloads()).toContainEqual({
      op: 'interject',
      session: a2a.id,
      text: 'hello Friday',
      to: 'default',
    }),
  )
  await click('返回')
  await count('button', 'Ivy，Being', 0)
  await count('button', '子会话', 1)
})

it('paints deterministic pastel bubbles for each sender in a group session', async () => {
  await bootPersonal()
  http.mockResolvedValueOnce(Response.json({ messages }))
  await click(/^项目房间，/)
  await see('来自 Ivy 的消息')
  await see('owner 的插话')
  const colors = sessionColors(['self', 'Friday', 'Ivy', 'owner'], 'light')
  const canvas = canvasOf('stage')
  const ratio = canvas.width / canvas.clientWidth
  const colorAt = (el: Element, dx: number) => {
    const box = el.getBoundingClientRect()
    const { data } = canvas
      .getContext('2d')!
      .getImageData(
        Math.round((box.left + dx) * ratio),
        Math.round((box.top + box.height / 2) * ratio),
        1,
        1,
      )
    return '#' + [data[0], data[1], data[2]].map((v) => v!.toString(16).padStart(2, '0')).join('')
  }
  const ivy = page.getByText('来自 Ivy 的消息', { exact: true }).element()
  const owner = page.getByText('owner 的插话', { exact: true }).element()
  expect(colorAt(ivy, -6)).toBe(colors.get('Ivy')!.toLowerCase())
  expect(colorAt(owner, -6)).toBe(colors.get('owner')!.toLowerCase())
  expect(colors.get('Ivy')).not.toBe(colors.get('owner'))
  const night = sessionColors(['self', 'Friday', 'Ivy', 'owner'], 'dark')
  dark.value = true
  await expect.poll(() => colorAt(ivy, -6)).toBe(night.get('Ivy')!.toLowerCase())
  await expect.poll(() => colorAt(owner, -6)).toBe(night.get('owner')!.toLowerCase())
  dark.value = false
})

it('centers unread badge counts without clipping the digits', async () => {
  const items = [1, 12, 120].map((unread, i) => ({
    ...summary,
    id: `badge-${i}`,
    title: `房间${i}`,
    unread,
    status: 'idle',
    nextCheckAt: undefined,
    lastMessage: '消息',
    goal: '',
  }))
  await bootPersonal(items)
  const canvas = canvasOf('stage')
  const ratio = canvas.width / canvas.clientWidth
  const ctx = canvas.getContext('2d')!
  for (const [index, label] of [
    [0, '1'],
    [1, '12'],
    [2, '99+'],
  ] as const) {
    const row = (await one('button', new RegExp(`^房间${index}，`))).element().getBoundingClientRect()
    const x0 = Math.round((row.right - 64) * ratio)
    const y0 = Math.round(row.top * ratio)
    const w = Math.round(64 * ratio)
    const h = Math.round(row.height * ratio)
    const { data } = ctx.getImageData(x0, y0, w, h)
    const green: { x: number; y: number }[] = []
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        if (data[i + 1]! > data[i]! + 40 && data[i + 1]! > data[i + 2]! + 30)
          green.push({ x, y })
      }
    expect(green.length, label).toBeGreaterThan(30)
    const gx = green.map((p) => p.x)
    const gy = green.map((p) => p.y)
    const left = Math.min(...gx),
      right = Math.max(...gx),
      top = Math.min(...gy),
      bottom = Math.max(...gy)
    expect((bottom - top + 1) / ratio).toBeGreaterThanOrEqual(12)
    expect(right).toBeLessThan(w - 1)
    const white: { x: number; y: number }[] = []
    for (let y = top + 2; y <= bottom - 2; y++)
      for (let x = left + 3; x <= right - 3; x++) {
        const i = (y * w + x) * 4
        if (data[i]! > 200 && data[i + 1]! > 200 && data[i + 2]! > 200)
          white.push({ x, y })
      }
    expect(white.length, label).toBeGreaterThan(5)
    const wx = white.map((p) => p.x)
    const wy = white.map((p) => p.y)
    const wLeft = Math.min(...wx),
      wRight = Math.max(...wx),
      wTop = Math.min(...wy),
      wBottom = Math.max(...wy)
    expect(Math.abs((wLeft + wRight) / 2 - (left + right) / 2)).toBeLessThanOrEqual(2)
    expect(Math.abs((wTop + wBottom) / 2 - (top + bottom) / 2)).toBeLessThanOrEqual(2)
    expect(wLeft).toBeGreaterThan(left)
    expect(wRight).toBeLessThan(right)
  }
})

it('opens human and single-sender sessions without group colors or rename', async () => {
  const emptyHuman = {
    ...summary,
    id: 'human-empty',
    kind: 'human',
    title: '',
    goal: '',
    participants: [],
    members: [],
    lastMessage: '',
    unread: 0,
    status: 'idle',
    nextCheckAt: undefined,
  }
  const named = {
    ...emptyHuman,
    id: 'human-named',
    title: '',
    participants: [{ kind: 'human', id: 'p', name: 'P', principalId: 'p' }],
    goal: '目标',
  }
  const silent = { ...emptyHuman, id: 'human-silent', status: 'running' }
  await bootPersonal([emptyHuman, named, silent])
  await shown('button', /^会话，空闲$/)
  await shown('button', /^P，P，目标，空闲$/)
  await shown('button', /^会话，进行中$/)
  http.mockResolvedValueOnce(
    Response.json({
      messages: [
        {
          id: 'h1',
          senderId: 'default',
          senderName: 'Friday',
          senderKind: 'agent',
          role: 'assistant',
          text: '单人消息',
          at: now,
        },
      ],
    }),
  )
  await click(/^会话，空闲$/)
  await see('单人消息')
  await absent('button', '重命名')
  await shown('textbox', '消息')
})

it('renames a runtime session, keeps edits on failure and cancels', async () => {
  await bootPersonal()
  const thread = [
    ...messages,
    {
      id: 'm3',
      senderId: 'Ivy',
      senderName: 'Ivy',
      senderKind: 'agent',
      role: 'assistant',
      text: '来自 Ivy 的另一条',
      to: 'ghost',
      at: now + 2,
    },
  ]
  http.mockResolvedValueOnce(Response.json({ messages: thread }))
  await click(/^项目房间，/)
  await see('来自 Ivy 的另一条')
  await click('重命名')
  await fill('会话名称', '新标题')
  await click('取消')
  await absent('button', '保存')
  await click('重命名')
  await fill('会话名称', '   ')
  await expect.element(await shown('button', '保存')).toBeDisabled()
  const pending = deferred<Response>()
  http.mockReturnValueOnce(pending.promise)
  await fill('会话名称', '新标题')
  await click('保存')
  await expect.element(await shown('button', '保存')).toBeDisabled()
  http.mockResolvedValueOnce(Response.json({ items: [summary] }))
  pending.resolve(Response.json({ ok: true }))
  await see('已重命名')
  await shown('heading', '新标题')
  await click('重命名')
  await fill('会话名称', '失败标题')
  http.mockResolvedValueOnce(Response.json({ error: 'x' }, { status: 503 }))
  await click('保存')
  await see('重命名失败')
  await click('取消')
  await absent('button', '保存')
})


it('archives an A2A sub-session from its header and restores it from the archived list', async () => {
  const a2a = { ...summary, kind: 'a2a' }
  await bootPersonal([a2a])
  const goalOnly = { ...a2a, id: 'a2a:Friday:room-2', title: '', lastMessage: '', goal: 'Goal only' }
  const blank = { ...a2a, id: 'a2a:Friday:room-3', title: '', lastMessage: '', goal: '' }
  let hidden = false
  let failArchive = true
  let failRestore = true
  let failArchived = false
  http.mockImplementation(async (_url, init) => {
    const input = JSON.parse(String(init?.body))
    if (input.op === 'read') return Response.json({ messages })
    if (input.op === 'archive') {
      if (failArchive) return Response.json({ error: 'x' }, { status: 503 })
      hidden = true
      return Response.json({ ok: true })
    }
    if (input.op === 'unarchive') {
      if (failRestore) return Response.json({ error: 'x' }, { status: 503 })
      hidden = false
      return Response.json({ ok: true })
    }
    if (input.op === 'list') return Response.json({ items: hidden ? [] : [a2a] })
    if (input.op === 'archived') {
      if (failArchived) return Response.json({ error: 'x' }, { status: 503 })
      return Response.json({ items: hidden ? [a2a, goalOnly, blank] : [] })
    }
    return Response.json({ ok: true })
  })
  await click('展开子会话')
  await click(/^项目房间/)
  await see('来自 Ivy 的消息')
  await shown('button', '清理')
  await click('清理')
  await see('归档失败')
  failArchive = false
  await click('清理')
  await vi.waitFor(() =>
    expect(payloads()).toContainEqual({ op: 'archive', session: a2a.id }),
  )
  await gone(/^项目房间/)
  await see('已归档')

  await click('查看已归档会话')
  await vi.waitFor(() =>
    expect(payloads()).toContainEqual({ op: 'archived' }),
  )
  await see('项目房间')
  await see('Goal only')
  await see('未命名会话')
  await shown('button', /^恢复 项目房间$/)
  await click(/^恢复 项目房间$/)
  await see('恢复失败')
  failRestore = false
  await click(/^恢复 项目房间$/)
  await vi.waitFor(() =>
    expect(payloads()).toContainEqual({ op: 'unarchive', session: a2a.id }),
  )
  await shown('button', /^项目房间/)
  await see('已恢复')
  await click('收起已归档会话')
  failArchived = true
  await click('查看已归档会话')
  await see('没有已归档的会话')
})
