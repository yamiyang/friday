import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { runAgent } from '../../src/conversation/agent'
import { canvasOf, fill, gone, press, see, shown } from './canvas'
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
  const base = {
    sessionId: latest.session,
    createdAt: latest.updatedAt,
    turnId: crypto.randomUUID(),
    status: 'completed',
  }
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
async function rail() {
  const status = (await shown('group', '会话状态')).element().getBoundingClientRect()
  const top = 57
  const bottom = status.top - 1
  return { top, bottom, height: bottom - top, center: (top + bottom) / 2 }
}
async function boot(messages: object[]) {
  reply(state)
  app(direct)
  await shown('button', /^Friday，/)
  reply({ messages })
  await openRow('Friday')
}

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

it('animates, previews and dismisses ticks without touching the messages', async () => {
  await boot(saved)
  await see('answer 19')
  const { top, bottom, center } = await rail()
  // Hover one tick, then a second while the first animation is still running.
  pointerMove(310, center)
  pointerMove(310, center - 10)
  pointerMove(310, center - 10)
  await wait(700)
  // Above the ticks, outside the rail, and below the newest tick.
  pointerMove(310, top + 20)
  await wait(50)
  pointerMove(700, center)
  await wait(500)
  pointerMove(310, bottom - 20)
  await wait(50)
  // A new user message adds a tick and keeps the earlier widths.
  await fill('消息', 'new question')
  await press('{Enter}')
  await see('new answer new question')
  pointerMove(310, center)
  await wait(200)
})

it('ignores pointer moves on the rail before any user message exists', async () => {
  await boot([])
  await see('已连接 Friday，发一条消息开始对话。')
  const { center } = await rail()
  pointerMove(310, center)
  pointerMove(700, center)
  await wait(100)
})

it('previews an empty marker as an image placeholder', async () => {
  await boot(pair('   ', 'image answer'))
  await see('image answer')
  const { center } = await rail()
  pointerMove(310, center)
  await see('[图片]')
  await wait(500)
  pointerMove(700, center)
  await gone('[图片]')
})

it('keeps older ticks clipped when they overflow the rail', async () => {
  await page.viewport(1180, 320)
  try {
    await boot(saved)
    await see('answer 19')
    const { top, height } = await rail()
    pointerMove(310, top + height - 20)
    await wait(500)
  } finally {
    await page.viewport(1180, 1400)
  }
})
