// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { PersonalSettings } from '../src/PersonalSettings'
import { loadBodies, transferBody, type BodySettings } from '../src/personal'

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
const sent = (n = -1) => JSON.parse(String(request.mock.calls.at(n)![1]!.body))
beforeEach(() => vi.stubGlobal('fetch', request))
afterEach(() => {
  cleanup()
  request.mockReset()
  vi.unstubAllGlobals()
  localStorage.clear()
})
const view = (name: string) => fireEvent.click(screen.getByRole('button', { name: '查看 ' + name }))
const back = () => fireEvent.click(screen.getByRole('button', { name: '返回 Being 列表' }))
const row = (name: string) => screen.findByRole('button', { name: new RegExp('^' + name) })
const form = (name: string) => within(screen.getByRole('form', { name: name + ' 的权限' }))
const radio = (name: string, mode: RegExp) =>
  form(name).getByRole('radio', { name: mode }) as HTMLInputElement
const save = (name: string) => fireEvent.click(form(name).getByRole('button', { name: '保存权限' }))
function open() {
  render(
    <PersonalSettings
      state={{ model: null, agents: [mia, leo] }}
      initial="agents"
      onChange={vi.fn()}
      onRemote={vi.fn()}
    />,
  )
  view('Mia')
}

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
  open()
  expect((await row('local')).textContent).toBe('local本机 · /work/project共享')
  expect((await row('build')).textContent).toBe('buildSSH 主机 · dev@build-box不授权')
  expect(screen.queryByRole('radio')).toBeNull()

  fireEvent.click(await row('build'))
  expect((await row('build')).getAttribute('aria-expanded')).toBe('true')
  expect(radio('build', /^不授权/).checked).toBe(true)
  expect(form('build').getByText(/FRIDAY_BODY_EXEC=1/)).toBeTruthy()
  expect(form('build').getByText(/文件是临时的/)).toBeTruthy()
  fireEvent.click(radio('build', /^完全授权/))
  expect(form('build').queryByText(/以你的账户权限运行/)).toBeNull()

  // An unsaved choice for another Body survives.
  fireEvent.click(await row('local'))
  fireEvent.click(radio('local', /^完全授权/))
  expect(form('local').getByText(/以你的账户权限运行/)).toBeTruthy()
  expect(request).toHaveBeenCalledOnce()
  reply(local, { ...build, policy: { relationship: 'private' }, active: true })
  save('build')
  expect((await form('build').findByRole('status')).textContent).toBe('已保存')
  expect(sent()).toEqual({ agent: mia.id, body: 'build', relationship: 'private' })
  expect((await row('build')).textContent).toContain('完全授权')
  expect((await row('local')).textContent).toContain('共享')
  expect(radio('local', /^完全授权/).checked).toBe(true)
  expect(form('local').queryByRole('status')).toBeNull()

  fireEvent.click(radio('build', /^共享/))
  expect(form('build').queryByRole('status')).toBeNull()
  fireEvent.click(await row('build'))
  expect(screen.queryByRole('form', { name: 'build 的权限' })).toBeNull()
})

it('lends one Body for a chosen time and shows the deadline', async () => {
  reply(local)
  open()
  fireEvent.click(await row('local'))
  expect(screen.queryByRole('combobox')).toBeNull()
  fireEvent.click(radio('local', /^租借/))
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '168' } })
  reply(lease(Date.now() + 1000000))
  save('local')
  await screen.findByRole('status')
  expect((await row('local')).textContent).toMatch(/租借至 .*\d/)
  expect(sent()).toEqual({ agent: mia.id, body: 'local', relationship: 'borrowed', hours: 168 })
})

const absent = { target: undefined, available: false }
it.each<[string, BodySettings, RegExp]>([
  ['an ended lease', lease(1), /租期已结束/],
  ['an unreadable policy', { ...local, policy: null, active: false }, /无法读取已保存的权限/],
  ['a disabled host', { ...local, available: false, active: false }, /已停用所有 Body/],
  ['a disabled terminal', { ...local, terminal: false }, /终端已在启动时停用/],
  ['no Docker', { ...build, ...absent, name: 'docker', type: 'docker' }, /没有安装 Docker/],
  ['no SSH', { ...build, available: false }, /没有可用的 SSH/],
  ['no worker', { ...build, ...absent, name: 'remote', type: 'remote' }, /先设置 FRIDAY_BODY_URL/],
])('states clearly when access is limited by %s', async (_, value, message) => {
  reply(value)
  open()
  fireEvent.click(await row(value.name))
  expect(screen.getByText(message)).toBeTruthy()
  if (!value.policy) expect(radio(value.name, /^不授权/).checked).toBe(true)
})

it('keeps the previous mode visible after a failed save and never submits twice', async () => {
  reply(local)
  open()
  fireEvent.click(await row('local'))
  fireEvent.click(radio('local', /^完全授权/))
  let finish!: (value: Response) => void
  request.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  const element = screen.getByRole('form', { name: 'local 的权限' })
  fireEvent.submit(element)
  fireEvent.submit(element)
  expect(request).toHaveBeenCalledTimes(2)
  await act(async () => finish(Response.json({}, { status: 503 })))
  expect(screen.getByRole('alert').textContent).toContain('权限没有改变')
  expect((await row('local')).textContent).toContain('共享')
  expect(radio('local', /^完全授权/).checked).toBe(true)
})

it('retries a failed read', async () => {
  fail()
  open()
  expect((await screen.findByRole('alert')).textContent).toContain('无法读取 Body 列表')
  reply(local)
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(await row('local')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('opens each Being with its own Bodies and offers none before a Being exists', async () => {
  reply({ ...local, policy: { relationship: 'private' } })
  open()
  expect((await row('local')).textContent).toContain('完全授权')
  back()
  reply(local, build)
  view('Leo')
  expect((await row('local')).textContent).toContain('共享')
  expect(sent()).toEqual({ agent: leo.id })
  fireEvent.click(await row('build'))
  expect(screen.getByRole('group', { name: 'Leo 可以怎样使用 build' })).toBeTruthy()
  back()
  fireEvent.click(screen.getByRole('button', { name: '新建 Being' }))
  expect(screen.queryByText('Body 权限')).toBeNull()
  expect(request).toHaveBeenCalledTimes(2)
})
