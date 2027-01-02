import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import { appColors } from '../../src/theme'
import { approve, probe, runAgent, type AgentEvent } from '../../src/conversation/agent'
import { shortNpub } from '../../src/lib/format'
import {
  absent,
  canvasOf,
  click,
  count,
  exposed,
  fill,
  fillAfter,
  focus,
  gone,
  holds,
  one,
  press,
  see,
  shown,
  tap,
  wheel,
} from './canvas'
import { app, deferred, fakeDirect, leave, openRow, publish, row, type FakeDirect } from './fixture'

vi.mock('../../src/conversation/agent', async (original) => ({
  ...(await original<typeof import('../../src/conversation/agent')>()),
  approve: vi.fn(),
  probe: vi.fn(),
  runAgent: vi.fn(),
}))

const peer = {
  pubkey: 'a'.repeat(64),
  name: 'Alice',
  messages: [{ id: '1', mine: false, text: 'private only', time: 1234 }],
  request: false,
  unread: 1,
}
const token = 'z'.repeat(48)
const info = { name: 'Remote', model: 'test-llm', tools: ['fs.read', 'fs.write'] }
const home = location.href
let direct: FakeDirect
let clipboard: ReturnType<typeof vi.spyOn>

const send = async (value: string) => {
  await fill('消息', value)
  await press('{Enter}')
}
async function connect() {
  await openRow('Friday')
  await click('连接 Being')
  await fillAfter('服务地址', token)
  await click('验证并连接')
  await see('test-llm')
}
beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  direct = fakeDirect()
  vi.mocked(probe).mockResolvedValue(info)
  clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
})
afterEach(async () => {
  leave()
  vi.restoreAllMocks()
  history.replaceState(null, '', home)
  await page.viewport(1180, 1400)
})

it('keeps approval and rich answers independent of execution details without exposing the token', async () => {
  app(direct)
  let emit!: (event: AgentEvent) => void
  const run = deferred<void>()
  vi.mocked(runAgent).mockImplementationOnce((_config, _id, _message, onEvent) => {
    emit = onEvent
    return run.promise
  })
  await connect()
  expect(probe).toHaveBeenCalledWith(
    { url: location.origin + '/agent', token },
    expect.any(AbortSignal),
  )
  expect(exposed()).not.toContain(token)
  await send('read file')
  await see('read file')
  emit({ type: 'reasoning', text: 'Checking file' })
  await gone('Checking file')
  const tool = { name: 'fs.write', id: '1', args: { path: 'test.ts', content: 'hello' } }
  emit({ type: 'tool', ...tool })
  emit({ type: 'approval', ...tool })
  await see(/test\.ts/)
  await click('允许一次')
  await vi.waitFor(() =>
    expect(approve).toHaveBeenCalledWith(expect.anything(), expect.any(String), '1', true),
  )
  emit({ type: 'result', id: '1', name: 'fs.write', result: 'wrote 5 bytes' })
  emit({ type: 'text', text: '**ready** ![ignore](https://example.org/track)' })
  emit({ type: 'done', used: 12, steps: 2 })
  run.resolve()
  await see('ready ignore https://example.org/track')
  await gone('wrote 5 bytes')
  await count('button', '复制', 2)
  await absent('button', '展开fs.write，已完成')
  await gone('2 步 · 12 tokens')
  await click('复制', 0)
  await vi.waitFor(() => expect(clipboard).toHaveBeenLastCalledWith('read file'))
  await click('复制', 1)
  await vi.waitFor(() =>
    expect(clipboard).toHaveBeenLastCalledWith(expect.stringContaining('ready')),
  )
  expect(performance.getEntriesByType('resource').some((r) => r.name.includes('example.org'))).toBe(
    false,
  )
  await click('新对话')
  await gone('read file')
})

it('isolates drafts, asks for a connection and accepts strangers only after consent', async () => {
  app(direct)
  await openRow('Friday')
  await send('draft')
  await shown('heading', '连接 Being')
  await click('关闭')
  publish(direct, [{ ...peer, request: true }])
  await openRow('Alice')
  await see('private only')
  await absent('textbox', '消息')
  await click('添加为联系人')
  await vi.waitFor(() => expect(direct.add).toHaveBeenCalledWith(peer.pubkey, undefined))
  await see('已添加为联系人')
  publish(direct, [peer])
  await send('human message')
  await vi.waitFor(() =>
    expect(direct.send).toHaveBeenCalledWith(peer.pubkey, 'human message', undefined),
  )
  expect(runAgent).not.toHaveBeenCalled()
  await openRow('Friday')
  await holds('消息', 'draft')
})

it('handles deep links, invitations and profile changes', async () => {
  history.replaceState(null, '', '/#/add?u=npubTEST')
  app(direct)
  await shown('heading', '新建聊天')
  expect(location.hash).toBe('')
  await click('添加联系人')
  await vi.waitFor(() => expect(direct.add).toHaveBeenCalledWith('#/add?u=npubTEST', ''))
  await absent('heading', '新建聊天')
  await click(/^我的资料/)
  await click('我的邀请链接')
  await see(direct.invite())
  await click('复制邀请链接')
  expect(clipboard).toHaveBeenCalledWith(direct.invite())
  await click('关闭')
  await click(/^我的资料/)
  await click('保存昵称')
  await vi.waitFor(() => expect(direct.setName).toHaveBeenCalledWith('Bob'))
  await absent('heading', '我的资料与设置')
  location.hash = '#/unrelated'
  location.hash = '#/add?u=npubNEXT'
  await holds('邀请链接或公钥', '#/add?u=npubNEXT')
  await click('我的邀请链接')
  await shown('heading', '我的邀请链接')
})

it('starts from the empty page and offers both ways to begin', async () => {
  app(direct)
  await see('选择一个会话开始聊天')
  await click('我的邀请链接')
  await shown('heading', '我的邀请链接')
  await press('{Escape}')
  await absent('heading', '我的邀请链接')
  await click('新建聊天', 1)
  await shown('textbox', '邀请链接或公钥')
  await absent('button', '新建 Being')
})

it('stops, retries, drops late events and disconnects', async () => {
  app(direct)
  await connect()
  const run = vi.mocked(runAgent)
  run.mockImplementationOnce(
    (_c, _s, _m, _on, signal) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error()))),
  )
  await send('abort me')
  await see('正在处理…')
  await click('停止生成')
  await see('已停止生成')
  run.mockRejectedValueOnce(Error('secret not for display'))
  await click('重试')
  await see('连接中断，请检查 Being')
  expect(exposed()).not.toContain('secret not for display')
  run.mockImplementationOnce(
    (_c, _s, _m, emit, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () =>
          queueMicrotask(() => {
            emit({ type: 'text', text: 'late words' })
            resolve()
          }),
        )
      }),
  )
  await send('stale turn')
  await click('重试')
  expect(run).toHaveBeenCalledTimes(3)
  await click('新对话')
  await gone('stale turn')
  await gone('late words')
  await click('Being 设置')
  await click('断开连接')
  await shown('button', '连接 Being')
})

it('reports storage, read and delivery failures and keeps the unsent text', async () => {
  direct.start.mockRejectedValueOnce(new Error())
  app(direct)
  await see(/无法打开本地消息库/)
  direct.read.mockRejectedValueOnce(new Error())
  publish(direct, [{ ...peer, request: true }])
  await openRow('Alice')
  await see('未能标记为已读')
  direct.add.mockRejectedValueOnce(new Error())
  await fill('备注名', ' Remote ')
  await click('添加为联系人')
  await see('无法接受请求')
  expect(direct.add).toHaveBeenLastCalledWith(peer.pubkey, 'Remote')
  publish(direct, [{ ...peer, unread: 0, messages: [] }], false)
  await see(/只有会话成员/)
  await see(`ID: ${shortNpub(peer.pubkey)} · 端到端加密`)
  direct.send.mockRejectedValueOnce(new Error())
  await send('keep me')
  await see('发送失败，请重试')
  await holds('消息', 'keep me')
  await click('联系人信息')
  await see(peer.pubkey)
  await click('复制公钥')
  await click('关闭')
  publish(direct, [
    { ...peer, unread: 0, messages: [{ ...peer.messages[0]!, mine: true, pending: true }] },
  ])
  await see(/等待发送$/)
})

it('pages recent messages, then copies, quotes and replies to the right one', async () => {
  const messages = Array.from({ length: 53 }, (_, i) => ({
    mine: i % 2 === 0,
    text: 'm' + i,
    id: 'id' + i,
    time: 1000 + i,
    replyTo: i ? 'id' + (i - 1) : undefined,
  }))
  app(direct)
  publish(direct, [{ ...peer, messages }])
  await openRow('Alice')
  await see('m52')
  wheel(-20_000)
  await see('回复了一条较早的消息')
  await gone('m2')
  const top = () => page.getByText('m5', { exact: true }).element().getBoundingClientRect().top
  const before = top()
  await click('加载更早的消息')
  await gone('回复了一条较早的消息')
  await expect.poll(() => Math.abs(top() - before)).toBeLessThanOrEqual(1)
  wheel(20_000)
  await see('m52')
  const last = (name: string) => click(name, -1)
  await last('回复')
  await see('回复 我：m52')
  await click('取消回复')
  await gone('回复 我：m52')
  clipboard.mockRejectedValueOnce(Error())
  await last('复制')
  await see('复制失败')
  await last('复制')
  await see('已复制')
  await last('回复')
  await send('quoted')
  await vi.waitFor(() => expect(direct.send).toHaveBeenCalledWith(peer.pubkey, 'quoted', 'id52'))
  await gone('回复 我：m52')
  await gone('已复制')
})

it('shows one pane at a time on a phone and both on a desktop', async () => {
  app(direct)
  await shown('textbox', '搜索会话')
  await see('选择一个会话开始聊天')
  await page.viewport(390, 844)
  await gone('选择一个会话开始聊天')
  await openRow('Friday')
  await shown('heading', 'Friday')
  await absent('textbox', '搜索会话')
  await click('返回')
  await shown('textbox', '搜索会话')
  await absent('heading', 'Friday')
})

it('frames the main pane with a top line and a rounded corner beside the sidebar only', async () => {
  app(direct)
  const at = (x: number, y: number) =>
    [...canvasOf('stage').getContext('2d')!.getImageData(x, y, 1, 1).data.slice(0, 3)].join()
  const rgb = (hex: string) =>
    [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16)).join()
  const { bg, line, surface } = {
    bg: rgb(appColors.light.bg),
    line: rgb(appColors.light.line),
    surface: rgb(appColors.light.surface),
  }
  for (const open of [false, true]) {
    if (open) await openRow('Friday')
    await shown('heading', open ? 'Friday' : '选择一个会话开始聊天')
    // Outside the arc, both lines next to it, and the pane inside.
    expect([at(300, 0), at(312, 0), at(900, 0), at(300, 12), at(300, 600), at(310, 10)]).toEqual([
      bg,
      line,
      line,
      line,
      line,
      surface,
    ])
  }
  // The lines below both headers continue each other.
  expect([at(150, 56), at(700, 56)]).toEqual([line, line])
  await page.viewport(390, 844)
  await absent('textbox', '搜索会话')
  await expect.poll(() => [at(0, 0), at(200, 0)]).toEqual([surface, surface])
})

it('follows the colour scheme of the system without a reload', async () => {
  app(direct)
  await openRow('Friday')
  const media = (value: string) =>
    cdp().send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value }],
    })
  // One pixel of the empty message list.
  const shade = () => {
    const canvas = canvasOf('stage')
    const at = (n: number) => Math.round(n * devicePixelRatio)
    return [...canvas.getContext('2d')!.getImageData(at(700), at(900), 1, 1).data.slice(0, 3)]
  }
  const rgb = (scheme: 'light' | 'dark') => {
    const hex = appColors[scheme].surface
    return [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16))
  }
  try {
    await media('dark')
    await expect.poll(shade).toEqual(rgb('dark'))
    await media('light')
    await expect.poll(shade).toEqual(rgb('light'))
  } finally {
    await media('')
  }
})

it('keeps the page behind a dialog inert and gives focus back', async () => {
  app(direct)
  await openRow('Friday')
  await focus('消息')
  await click('Being 设置')
  await shown('heading', '连接 Being')
  const stage = document.getElementById('stage')!
  const layer = document.getElementById('layer')!
  expect(stage.inert).toBe(true)
  expect(layer.getAttribute('aria-label')).toBe('连接 Being')
  await shown('dialog', '连接 Being')
  // Clicks on the contents keep the dialog open. Clicks on the backdrop close it.
  const box = (await one('heading', '连接 Being')).element().getBoundingClientRect()
  await tap('layer', box.x + 5, box.y + 5)
  await shown('dialog', '连接 Being')
  await tap('layer', 5, 5)
  await absent('dialog')
  expect(stage.inert).toBe(false)
  expect(stage.contains(document.activeElement)).toBe(true)
  await shown('button', row('Friday'))
})
