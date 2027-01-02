import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { shortNpub } from '../../src/lib/format'
import { appColors } from '../../src/theme'
import { all, canvasOf, click, count, fill, gone, one, see, shown } from './canvas'
import { app, fakeDirect, identity, leave, publish, type FakeDirect } from './fixture'

const now = Date.now()
const peer = {
  pubkey: 'b'.repeat(64),
  name: 'Alice',
  request: false,
  unread: 0,
  messages: [
    { id: '1', text: '**First**', mine: false, time: now },
    { id: '2', text: '**Second** [line](https://example.invalid)', mine: true, time: now },
  ],
}
let direct: FakeDirect
beforeEach(() => {
  direct = fakeDirect()
})
afterEach(() => {
  leave()
  vi.restoreAllMocks()
})

it('lists Beings before private conversations with a plain preview, badge and time', async () => {
  app(direct)
  await shown('button', '我的资料与设置，离线')
  publish(direct, [peer])
  await shown('button', '我的资料与设置，已连接')
  await shown('button', /^Alice，我：Second line · \d\d:\d\d$/)
  const rows = all('button', /^(Friday|Alice)，/)
  expect(rows.map((el) => el.textContent!.split('，')[0])).toEqual(['Friday', 'Alice'])
  expect(rows[0]!.textContent).toBe('Friday，未连接')
})

it('searches names and the latest message, and marks strangers', async () => {
  app(direct)
  publish(direct, [
    { ...peer, request: true, messages: peer.messages.slice(0, 1) },
    { ...peer, name: 'Carol', pubkey: 'c'.repeat(64), messages: [] },
  ])
  await shown('button', /^Alice，陌生人，First/)
  await fill('搜索会话', ' fIRst ')
  await count('button', /^(Friday|Alice|Carol)/, 1)
  await shown('button', /^Alice/)
  await fill('搜索会话', 'CAROL')
  await shown('button', 'Carol')
  await count('button', /^(Friday|Alice|Carol)/, 1)
  await fill('搜索会话', 'unknown')
  await see('没有匹配的会话')
  await fill('搜索会话', '')
  await gone('没有匹配的会话')
  await count('button', /^(Friday|Alice|Carol)/, 3)
})

it('falls back to the public identifier and opens the profile and new chat dialogs', async () => {
  direct.name = ''
  const { chat } = app(direct)
  const label = shortNpub(identity.pubkey)
  expect(label).toMatch(/^npub1/)
  await click(/^我的资料/)
  await shown('heading', '我的资料与设置')
  await click('关闭')
  await click('新建聊天')
  await shown('heading', '新建聊天')
  expect(chat.value!.panel.value).toBe('新建聊天')
})

it('darkens a button while it is held and acts on release', async () => {
  app(direct)
  const target = await one('button', '新建聊天')
  const { left, top, height } = target.element().getBoundingClientRect()
  const canvas = canvasOf('stage')
  const shade = () => {
    const at = (v: number) => Math.round(v * (canvas.width / canvas.clientWidth))
    const { data } = canvas.getContext('2d')!.getImageData(at(left + 4), at(top + height / 2), 1, 1)
    return data[0]! + data[1]! + data[2]!
  }
  const idle = shade()
  await Promise.all([
    target.click({ delay: 600 }),
    // Hovering alone changes the three channels by about 40 in total.
    expect
      .poll(() => idle - shade(), { interval: 20 })
      .toBeGreaterThan(60)
      .then(() => expect(all('heading', '新建聊天')).toEqual([])),
  ])
  await shown('heading', '新建聊天')
})

it('frames the sidebar avatars with the default line colour', async () => {
  app(direct)
  await shown('button', '我的资料与设置，离线')
  const profile = (await one('button', '我的资料与设置，离线')).element().getBoundingClientRect()
  const canvas = canvasOf('stage')
  const scale = canvas.width / canvas.clientWidth
  const pixel = (x: number, y: number) => {
    const { data } = canvas
      .getContext('2d')!
      .getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1)
    return [data[0], data[1], data[2]]
  }
  // The 28px profile avatar sits inside the row's 6px padding.
  const x = profile.left + 6
  const y = profile.top + profile.height / 2
  const line = appColors.light.line
  expect(pixel(x + 0.5, y)).toEqual([1, 3, 5].map((offset) => parseInt(line.slice(offset, offset + 2), 16)))
})
