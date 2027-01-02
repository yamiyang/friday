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
