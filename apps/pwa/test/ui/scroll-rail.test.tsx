import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runAgent } from '../../src/conversation/agent'
import { canvasOf, fill, press, see, shown } from './canvas'
import {
  app,
  fakeDirect,
  leave,
  leavePersonalMode,
  openRow,
  personalMode,
  stubFetch,
  type FakeDirect,
} from './fixture'

vi.mock('../../src/conversation/agent', async (original) => ({
  ...(await original<typeof import('../../src/conversation/agent')>()),
  runAgent: vi.fn(),
}))

const primary = { id: 'default', name: 'Friday', persona: '', gender: '', model: 'm' }
const latest = {
  session: crypto.randomUUID(),
  title: 'First topic',
  preview: 'question 19',
  updatedAt: 1700000000,
}
function pair(content: string, output: string) {
  const base = { sessionId: latest.session, createdAt: latest.updatedAt, turnId: crypto.randomUUID(), status: 'completed' }
  return [
    { ...base, id: crypto.randomUUID(), senderId: 'self', content },
    { ...base, id: crypto.randomUUID(), senderId: 'default', content: output },
  ]
}
const saved = Array.from({ length: 20 }, (_, i) => pair('question ' + i, 'answer ' + i)).flat()
const state = { agents: [primary], history: { default: latest } }
const http = vi.fn<typeof fetch>()
let direct: FakeDirect

const reply = (data: unknown, status = 200) =>
  http.mockResolvedValueOnce(Response.json(data, { status }))
function pointerMove(clientX: number, clientY: number) {
  canvasOf('stage').dispatchEvent(
    new PointerEvent('pointermove', { clientX, clientY, bubbles: true, pointerId: 1 }),
  )
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  direct = fakeDirect()
  personalMode()
  stubFetch(http)
  vi.mocked(runAgent).mockImplementation(async (_config, _session, value, emit) => {
    emit({ type: 'text', text: 'new answer ' + value })
    emit({ type: 'done', steps: 1, used: 3 })
  })
})
afterEach(() => {
  leave()
  leavePersonalMode()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('animates, hovers and dismisses ticks without touching the messages', async () => {
  reply(state)
  app(direct)
  await shown('button', /^Friday，/)
  reply({ messages: saved })
  await openRow('Friday')
  await see('answer 19')
  const input = (await shown('textbox', '消息')).element().getBoundingClientRect()
  const hover = input.top - 200
  // Hover one tick, then a second while the first animation is still running.
  pointerMove(310, hover)
  pointerMove(310, hover - 10)
  pointerMove(310, hover - 10)
  await wait(700)
  // Leave the rail, then point far above the newest ticks.
  pointerMove(700, 400)
  await wait(500)
  pointerMove(310, 80)
  await wait(100)
  // A new user message adds a tick and keeps the earlier widths.
  await fill('消息', 'new question')
  await press('{Enter}')
  await see('new answer new question')
  pointerMove(310, hover)
  await wait(200)
})

it('ignores pointer moves on the rail before any user message exists', async () => {
  reply(state)
  app(direct)
  await shown('button', /^Friday，/)
  reply({ messages: [] })
  await openRow('Friday')
  await see('已连接 Friday，发一条消息开始对话。')
  pointerMove(310, 500)
  pointerMove(700, 500)
  await wait(100)
})
