import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { Dialog } from '../../src/components/Dialog'
import { loadBodies, transferBody, type BodySettings } from '../../src/personal'
import { PersonalSettings } from '../../src/PersonalSettings'
import {
  absent,
  all,
  announced,
  click,
  close,
  count,
  gone,
  mount,
  one,
  openMenu,
  press,
  see,
  shown,
} from './canvas'
import { deferred } from './fixture'

const request = vi.fn<typeof fetch>()
const local: BodySettings = {
  name: 'local',
  type: 'local',
  available: true,
  terminal: true,
  root: '/work/project',
  policy: { relationship: 'shared' },
  active: true,
}
const build: BodySettings = {
  name: 'build',
  type: 'ssh',
  target: 'dev@build-box',
  available: true,
  terminal: false,
  policy: { relationship: 'none' },
  active: false,
}
const lease = (expiresAt: number): BodySettings => ({
  ...local,
  policy: { relationship: 'borrowed', expiresAt },
  active: expiresAt > Date.now(),
})
const mia = { id: crypto.randomUUID(), name: 'Mia', gender: '', persona: '' }
const leo = { ...mia, id: crypto.randomUUID(), name: 'Leo' }
const reply = (...bodies: unknown[]) => request.mockResolvedValueOnce(Response.json({ bodies }))
const fail = () => request.mockResolvedValueOnce(Response.json({}, { status: 503 }))
const sent = () => JSON.parse(String(request.mock.calls.at(-1)![1]!.body))

const settings = () => (
  <PersonalSettings
    state={{ model: null, agents: [mia, leo] }}
    initial="agents"
    onChange={vi.fn()}
    onRemote={vi.fn()}
  />
)
async function open() {
  mount(settings())
  await click('查看 Mia')
}
const toggle = (name: string) => click(new RegExp(`^(展开|收起)${name}，`))
const status = (name: string, text: string) =>
  shown('button', new RegExp(`^(展开|收起)${name}，.*，${text}$`))
/** Modes repeat in every open Body, listed from top to bottom. */
const mode = (title: string, index = 0) => one('checkbox', new RegExp(`^${title}，`), index)
const choose = async (title: string, index = 0) => (await mode(title, index)).click()
const chosen = async (title: string, index = 0) =>
  expect.element(await mode(title, index)).toBeChecked()

beforeEach(() => vi.stubGlobal('fetch', request))
afterEach(() => {
  close()
  request.mockReset()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('reads and saves Bodies only through the local owner endpoint', async () => {
  reply(local, build)
  expect(await loadBodies(mia.id)).toEqual([local, build])
  expect(request.mock.calls[0]![0]).toBe('/local/v1/body')
  expect(sent()).toEqual({ agent: mia.id })
  reply(lease(5))
  expect(await transferBody(mia.id, 'local', 'borrowed', 8)).toEqual([lease(5)])
  expect(sent()).toEqual({ agent: mia.id, body: 'local', relationship: 'borrowed', hours: 8 })
  reply({ ...local, policy: { relationship: 'admin' } })
  await expect(loadBodies(mia.id)).rejects.toThrow()
})

it('lists every Body and changes one without touching the others', async () => {
  reply(local, build)
  await open()
  await shown('button', '展开local，本机 · /work/project，共享')
  await shown('button', '展开build，SSH 主机 · dev@build-box，不授权')
  await absent('checkbox')

  await toggle('build')
  await chosen('不授权')
  await see(/FRIDAY_BODY_EXEC=1/)
  await see(/文件是临时的/)
  await choose('完全授权')
  await chosen('完全授权')
  await gone(/以你的账户权限运行/)

  // An unsaved choice for another Body survives.
  await toggle('local')
  await choose('完全授权')
  await see(/以你的账户权限运行/)
  expect(request).toHaveBeenCalledOnce()
  reply(local, { ...build, policy: { relationship: 'private' }, active: true })
  await click('保存权限', 1)
  await see('已保存')
  expect(announced()).toBe('已保存')
  expect(sent()).toEqual({ agent: mia.id, body: 'build', relationship: 'private' })
  await status('build', '完全授权')
  await status('local', '共享')
  await chosen('完全授权')

  await choose('共享', 1)
  await gone('已保存')
  await toggle('build')
  await count('button', '保存权限', 1)
})

it('lends one Body for a chosen time and shows the deadline', async () => {
  reply(local)
  await open()
  await toggle('local')
  await absent('combobox')
  await choose('租借')
  await openMenu('租期（从保存时算起），8 小时')
  await press('{ArrowDown}{ArrowDown}{Enter}')
  await shown('combobox', '租期（从保存时算起），7 天')
  reply(lease(Date.now() + 1000000))
  await click('保存权限')
  await status('local', '租借至 .*\\d')
  expect(sent()).toEqual({ agent: mia.id, body: 'local', relationship: 'borrowed', hours: 168 })
})

it('closes an open lease menu before the dialog on Escape', async () => {
  const onClose = vi.fn()
  reply(local)
  mount(
    null,
    <Dialog title="设置" onClose={onClose}>
      {settings()}
    </Dialog>,
  )
  await click('查看 Mia')
  await toggle('local')
  await choose('租借')
  await openMenu(undefined, 'layer')
  const menu = () => document.querySelector('body > canvas')
  await expect.poll(menu).not.toBeNull()
  await userEvent.keyboard('{Escape}')
  await expect.poll(menu).toBeNull()
  expect(onClose).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalled()
})

const absentTool = { target: undefined, available: false }
it.each<[string, BodySettings, RegExp]>([
  ['an ended lease', lease(1), /租期已结束/],
  ['an unreadable policy', { ...local, policy: null, active: false }, /无法读取已保存的权限/],
  ['a disabled host', { ...local, available: false, active: false }, /已停用所有 Body/],
  ['a disabled terminal', { ...local, terminal: false }, /终端已在启动时停用/],
  ['no Docker', { ...build, ...absentTool, name: 'docker', type: 'docker' }, /没有安装 Docker/],
  ['no SSH', { ...build, available: false }, /没有可用的 SSH/],
  [
    'no worker',
    { ...build, ...absentTool, name: 'remote', type: 'remote' },
    /先设置 FRIDAY_BODY_URL/,
  ],
])('states clearly when access is limited by %s', async (_, value, message) => {
  reply(value)
  await open()
  await toggle(value.name)
  if (message.source === '租期已结束') await status('local', '租期已结束')
  else await see(message)
  if (!value.policy) await chosen('不授权')
})

it('keeps the previous mode visible after a failed save and never submits twice', async () => {
  reply(local)
  await open()
  await toggle('local')
  await choose('完全授权')
  const saving = deferred<Response>()
  request.mockReturnValueOnce(saving.promise)
  await click('保存权限')
  await expect.element(await one('button', '保存中…')).toBeDisabled()
  await press('{Enter}')
  expect(request).toHaveBeenCalledTimes(2)
  saving.resolve(Response.json({}, { status: 503 }))
  await see(/权限没有改变/)
  expect(announced()).toContain('权限没有改变')
  await status('local', '共享')
  await chosen('完全授权')
})

it('retries a failed read', async () => {
  fail()
  await open()
  await see(/无法读取 Body 列表/)
  reply(local)
  await click('重试')
  await status('local', '共享')
  await gone(/无法读取 Body 列表/)
})

it('opens each Being with its own Bodies and offers none before a Being exists', async () => {
  reply({ ...local, policy: { relationship: 'private' } })
  await open()
  await status('local', '完全授权')
  await click('返回 Being 列表')
  reply(local, build)
  await click('查看 Leo')
  await status('local', '共享')
  expect(sent()).toEqual({ agent: leo.id })
  await toggle('build')
  await see('Leo 可以怎样使用 build')
  await click('返回 Being 列表')
  await click('新建 Being')
  await shown('textbox', '名字')
  expect(all('heading', 'Body 权限')).toEqual([])
  expect(request).toHaveBeenCalledTimes(2)
})
