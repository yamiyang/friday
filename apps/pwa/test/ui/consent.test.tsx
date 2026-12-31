import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DirectState } from '../../src/direct'
import { absent, click, close, count, gone, see, wheel } from './canvas'
import { app, fakeDirect, leave, openRow, publish, type FakeDirect } from './fixture'

type Message = DirectState['peers'][number]['messages'][number]
const river = 'a'.repeat(64)
const ivy = 'b'.repeat(64)
let direct: FakeDirect
const message = (
  change: object = {},
  args: Record<string, string> = { path: 'notes.md' },
): Message => ({
  id: 'm1',
  text: 'River 请求授权',
  mine: false,
  time: Date.now(),
  consent: {
    details: {
      id: 'request',
      bodyId: 'local',
      grantId: 'grant',
      tenant: 'local',
      workspace: 'self',
      principal: 'River',
      session: 's',
      action: { name: 'fs.write', args },
      expiresAt: Date.now() + 60000,
    },
    challenge: '{}',
    path: [river],
    ...change,
  },
})
const show = (item: Message, request = false) =>
  publish(direct, [{ pubkey: river, name: 'River', request, unread: 0, messages: [item] }])
async function open(item: Message, request = false) {
  app(direct)
  await vi.waitFor(() => expect(direct.start).toHaveBeenCalled())
  show(item, request)
  await openRow('River')
}
beforeEach(() => {
  direct = fakeDirect()
})
afterEach(() => {
  leave()
  close()
})

it('shows the exact action and sends one decision', async () => {
  await open(message())
  await see('River 请求你授权')
  await see('fs.write')
  await see('notes.md')
  await see(/^local$/)
  direct.decide.mockRejectedValueOnce(Error('offline'))
  await click('允许这一次')
  await see('没有发送成功，请重试。')
  await click('允许这一次')
  expect(direct.decide.mock.calls).toEqual([
    [river, 'm1', true],
    [river, 'm1', true],
  ])
  show(message({ allowed: true }))
  await see('已允许')
  await absent('button', '拒绝')
})

it('can refuse and then shows the result', async () => {
  await open(message())
  await click('拒绝')
  expect(direct.decide).toHaveBeenCalledExactlyOnceWith(river, 'm1', false)
  show(message({ allowed: false }))
  await see('已拒绝')
})

it('names every identity that passed the request on and reveals hidden characters', async () => {
  await open(message({ path: [ivy, river] }, { command: 'ls \u202Egpj.exe\u0007\nrm' }))
  await see(/这个请求来自另一个 Being/)
  await see(/ls \\u202egpj\.exe\\u0007/)
})

it('cannot decide after the deadline or for a stranger', async () => {
  const late = message()
  late.consent!.details.expiresAt = Date.now() - 1
  await open(late)
  await see('已过期')
  await absent('button', '允许这一次')
  show(message(), true)
  await see('添加为联系人后才能处理。')
  await count('button', '允许这一次', 0)
})

it('keeps an older request reachable above a long conversation', async () => {
  const later = Array.from({ length: 40 }, (_, i) => ({
    id: 'later' + i,
    text: 'later ' + i,
    mine: false,
    time: Date.now(),
  }))
  app(direct)
  await vi.waitFor(() => expect(direct.start).toHaveBeenCalled())
  publish(direct, [
    { pubkey: river, name: 'River', request: false, unread: 0, messages: [message(), ...later] },
  ])
  await openRow('River')
  await see('later 39')
  await gone('fs.write')
  await expect
    .poll(() => {
      wheel(-2000)
      return document.body.textContent!.includes('fs.write')
    })
    .toBe(true)
  await click('允许这一次')
  expect(direct.decide).toHaveBeenCalledExactlyOnceWith(river, 'm1', true)
})
