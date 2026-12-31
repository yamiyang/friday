// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PersonalSettings } from '../src/PersonalSettings'
import { loadBody, transferBody, type BodySettings } from '../src/personal'

const request = vi.fn<typeof fetch>()
const shared: BodySettings = {
  available: true,
  terminal: true,
  root: '/work/project',
  policy: { relationship: 'shared' },
  active: true,
}
const mia = { id: crypto.randomUUID(), name: 'Mia', gender: '', persona: '' }
const leo = { ...mia, id: crypto.randomUUID(), name: 'Leo' }
const lease = (expiresAt: number): BodySettings => ({
  ...shared,
  policy: { relationship: 'borrowed', expiresAt },
  active: expiresAt > Date.now(),
})
const reply = (value: unknown, status = 200) =>
  request.mockResolvedValueOnce(Response.json(value, { status }))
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
const radio = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement
const save = () => fireEvent.click(screen.getByRole('button', { name: '保存权限' }))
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

it('reads and saves the mode only through the local owner endpoint', async () => {
  reply(shared)
  expect(await loadBody(mia.id)).toEqual(shared)
  expect(request.mock.calls[0]![0]).toBe('/local/v1/body')
  expect(sent()).toEqual({ agent: mia.id })
  reply(lease(5))
  expect(await transferBody(mia.id, 'borrowed', 8)).toEqual(lease(5))
  expect(sent()).toEqual({ agent: mia.id, relationship: 'borrowed', hours: 8 })
  reply({ ...shared, policy: { relationship: 'admin' } })
  await expect(loadBody(mia.id)).rejects.toThrow()
})

it('explains the current mode, then saves full trust with a visible warning', async () => {
  reply(shared)
  open()
  expect(await screen.findByText('当前模式：共享')).toBeTruthy()
  expect(screen.getByText('工作目录：/work/project')).toBeTruthy()
  expect(radio(/^共享/).checked).toBe(true)
  expect(screen.queryByText(/以你的账户权限运行/)).toBeNull()
  fireEvent.click(radio(/^完全授权/))
  expect(screen.getByText(/以你的账户权限运行/)).toBeTruthy()
  expect(request).toHaveBeenCalledOnce()
  reply({ ...shared, policy: { relationship: 'private' } })
  save()
  expect(await screen.findByText('当前模式：完全授权')).toBeTruthy()
  expect(sent()).toEqual({ agent: mia.id, relationship: 'private' })
  expect(screen.getByRole('status').textContent).toBe('已保存')
  fireEvent.click(radio(/^共享/))
  expect(screen.queryByRole('status')).toBeNull()
})

it('lends for a chosen time and shows the deadline', async () => {
  reply(shared)
  open()
  await screen.findByText('当前模式：共享')
  expect(screen.queryByRole('combobox')).toBeNull()
  fireEvent.click(radio(/^租借/))
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '168' } })
  reply(lease(Date.now() + 1000000))
  save()
  expect(await screen.findByText(/当前模式：租借，.* 到期/)).toBeTruthy()
  expect(sent()).toEqual({ agent: mia.id, relationship: 'borrowed', hours: 168 })
})

it.each([
  [lease(1), '租期已结束'],
  [{ ...shared, policy: null }, '无法读取已保存的模式'],
  [{ ...shared, available: false }, '本次启动已停用本机工作区'],
  [{ ...shared, terminal: false }, '终端已在启动时停用'],
])('states clearly when access is limited %#', async (value, message) => {
  reply(value)
  open()
  expect(await screen.findByText(new RegExp(message))).toBeTruthy()
})

it('keeps the previous mode visible after a failed save and never submits twice', async () => {
  reply(shared)
  open()
  await screen.findByText('当前模式：共享')
  fireEvent.click(radio(/^完全授权/))
  let finish!: (value: Response) => void
  request.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  const form = radio(/^共享/).closest('form')!
  fireEvent.submit(form)
  fireEvent.submit(form)
  expect(request).toHaveBeenCalledTimes(2)
  await act(async () => finish(Response.json({}, { status: 503 })))
  expect(screen.getByRole('alert').textContent).toContain('权限没有改变')
  expect(screen.getByText('当前模式：共享')).toBeTruthy()
  expect(radio(/^完全授权/).checked).toBe(true)
})

it('retries a failed read and ignores answers after the panel closes', async () => {
  reply({}, 503)
  open()
  expect((await screen.findByRole('alert')).textContent).toContain('无法读取本机权限')
  reply(shared)
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await screen.findByText('当前模式：共享')
  back()
  for (const status of [200, 503]) {
    let finish!: (value: Response) => void
    request.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    view('Mia')
    back()
    await act(async () => finish(Response.json(shared, { status })))
    expect(screen.queryByText('当前模式：共享')).toBeNull()
  }
})

it('opens each Being with its own mode and offers none before a Being exists', async () => {
  reply({ ...shared, policy: { relationship: 'private' } })
  open()
  expect(await screen.findByText('当前模式：完全授权')).toBeTruthy()
  expect(screen.getByRole('group', { name: 'Mia 可以怎样使用这台电脑' })).toBeTruthy()
  back()
  reply(shared)
  view('Leo')
  expect(await screen.findByText('当前模式：共享')).toBeTruthy()
  expect(sent()).toEqual({ agent: leo.id })
  expect(screen.getByRole('group', { name: 'Leo 可以怎样使用这台电脑' })).toBeTruthy()
  back()
  fireEvent.click(screen.getByRole('button', { name: '新建 Being' }))
  expect(screen.queryByText('本机权限')).toBeNull()
  expect(request).toHaveBeenCalledTimes(2)
})
