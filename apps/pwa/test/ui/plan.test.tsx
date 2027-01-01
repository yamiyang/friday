import { afterEach, expect, it, vi } from 'vitest'
import { PlanSettings } from '../../src/PlanSettings'
import { click, mount, see, close } from './canvas'

const profile = { id: 'default', name: 'Friday', gender: '', persona: '' }
const state = { model: null, agents: [profile] }
const chatgpt = {
  id: 'chatgpt',
  label: 'ChatGPT',
  title: 'ChatGPT 订阅',
  description: '可为该 Being 选择 ChatGPT 账号。订阅额度用于你主动发起的对话。',
  origin: 'https://auth.openai.com',
}
const fake = {
  id: 'fake',
  label: 'Fake',
  title: 'Fake 订阅',
  description: '另一个订阅账号。',
  origin: 'https://auth.example.test',
}
const account = { provider: chatgpt.id, id: 'one', label: 'Mock account' }
const other = { provider: fake.id, id: 'two', label: 'Other account' }
const selected = { provider: chatgpt.id, account: account.id, model: 'test' }
const http = vi.fn<typeof fetch>()
const update = vi.fn()

afterEach(() => {
  close()
  vi.unstubAllGlobals()
  http.mockReset()
  update.mockReset()
  localStorage.clear()
})

it('lists authorized accounts, adds a login and selects a model for this Being', async () => {
  vi.stubGlobal('fetch', http)
  http
    .mockResolvedValueOnce(Response.json({ providers: [chatgpt, fake] }))
    .mockResolvedValueOnce(Response.json({ accounts: [account, other] }))
  mount(<PlanSettings agent={profile} update={update} />)
  await click('查看订阅账号')
  await see('可为该 Being 选择 ChatGPT 账号。订阅额度用于你主动发起的对话。')
  await see('另一个订阅账号。')
  await see(other.label)
  http.mockResolvedValueOnce(
    Response.json({ url: 'https://auth.openai.com/api/accounts/authorize?state=fixture' }),
  )
  await click('Continue with ChatGPT')
  await see('打开 ChatGPT 授权页面')
  http.mockResolvedValueOnce(Response.json({ models: [selected.model] }))
  await click(account.label)
  http.mockResolvedValueOnce(Response.json({ ok: true }))
  http.mockResolvedValueOnce(Response.json({ ...state, plans: { default: selected } }))
  await click(selected.model)
  await vi.waitFor(() =>
    expect(update).toHaveBeenCalledWith({ ...state, plans: { default: selected } }),
  )
  expect(JSON.parse(String(http.mock.calls[4]![1]?.body))).toEqual({
    op: 'select',
    agent: profile.id,
    ...selected,
  })
})

it('can refresh, clear or disconnect a plan and reports errors from the host', async () => {
  vi.stubGlobal('fetch', http)
  http
    .mockResolvedValueOnce(Response.json({ providers: [chatgpt] }))
    .mockResolvedValueOnce(Response.json({ accounts: [account] }))
  mount(<PlanSettings agent={profile} selected={selected} update={update} />)
  await click('查看订阅账号')
  await see('当前模型 · test')
  await see('Mock account · 当前账号')
  http.mockResolvedValueOnce(new Response(null, { status: 403 }))
  await click('刷新账号')
  await see('订阅账号连接或设置失败，请检查授权后重试。')
  http.mockResolvedValueOnce(
    Response.json({ accounts: [account, { provider: chatgpt.id, id: 'three', label: 'Third' }] }),
  )
  await click('刷新账号')
  await see('Third')
  http.mockResolvedValueOnce(Response.json({ ok: true }))
  http.mockResolvedValueOnce(Response.json(state))
  await click('恢复默认模型')
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1))
  http.mockResolvedValueOnce(Response.json({ ok: true }))
  http.mockResolvedValueOnce(Response.json({ accounts: [] }))
  http.mockResolvedValueOnce(Response.json(state))
  await click('断开账号', 0)
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2))
})

it('refuses an authorization link outside the provider origin', async () => {
  vi.stubGlobal('fetch', http)
  http
    .mockResolvedValueOnce(Response.json({ providers: [chatgpt] }))
    .mockResolvedValueOnce(Response.json({ accounts: [] }))
  mount(<PlanSettings agent={profile} update={update} />)
  await click('查看订阅账号')
  await see(chatgpt.description)
  http.mockResolvedValueOnce(Response.json({ url: 'https://other.example/authorize' }))
  await click('Continue with ChatGPT')
  await see('订阅账号连接或设置失败，请检查授权后重试。')
})
