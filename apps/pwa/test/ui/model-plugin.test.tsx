import { afterEach, expect, it, vi } from 'vitest'
import { modelPlugin } from '../../src/settings/plugins/model'
import { click, close, exposed, fill, fillAfter, holds, mount, press, see, shown } from './canvas'
import { deferred } from './fixture'

const profile = { id: 'default', name: 'Friday', gender: '', persona: '' }
const state = { agents: [{ ...profile, model: 'test' }] }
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
const saved = { baseURL: 'https://models.example/v1', model: 'example-model' }
const http = vi.fn<typeof fetch>()
const update = vi.fn()
let calls: { url: string; body: Record<string, unknown> }[] = []

afterEach(() => {
  close()
  vi.unstubAllGlobals()
  http.mockReset()
  update.mockReset()
  localStorage.clear()
  calls = []
})

function handle(fn: (body: Record<string, unknown>) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', http)
  http.mockImplementation(async (url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    calls.push({ url: String(url), body })
    if (url === '/local/v1/state') return Response.json(state)
    if (url === '/local/v1/plugins/model') return fn(body)
    return new Response(null, { status: 404 })
  })
}

it('lists authorized accounts, adds a login and selects a model for this Being', async () => {
  let selection: typeof selected | null = null
  handle((body) => {
    if (body.op === 'agent')
      return Response.json({ providers: [chatgpt, fake], accounts: [account, other], selection })
    if (body.op === 'login')
      return Response.json({ url: 'https://auth.openai.com/api/accounts/authorize?state=fixture' })
    if (body.op === 'models') return Response.json({ models: [selected.model] })
    if (body.op === 'select') {
      selection = {
        provider: String(body.provider),
        account: String(body.account),
        model: String(body.model),
      }
      return Response.json({ ok: true })
    }
    return new Response(null, { status: 400 })
  })
  mount(modelPlugin.agent!({ agent: profile, onChange: update }))
  expect(calls).toEqual([])
  await click('查看订阅账号')
  await see(chatgpt.description)
  await see(fake.description)
  await see(other.label)
  await click('Continue with ChatGPT')
  await see('打开 ChatGPT 授权页面')
  await click(account.label)
  await see(selected.model)
  await click(selected.model)
  await vi.waitFor(() => expect(update).toHaveBeenCalledWith(state))
  expect(selection).toEqual(selected)
  expect(calls.find((call) => call.body.op === 'select')!.body).toEqual({
    op: 'select',
    agent: profile.id,
    ...selected,
  })
  expect(calls.filter((call) => call.url === '/local/v1/state')).toHaveLength(1)
})

it('can refresh, clear or disconnect a plan and reports errors from the host', async () => {
  let accounts = [account]
  let selection: typeof selected | null = selected
  let fail = false
  handle((body) => {
    if (fail) return new Response(null, { status: 403 })
    if (body.op === 'agent') return Response.json({ providers: [chatgpt], accounts, selection })
    if (body.op === 'clear') {
      selection = null
      return Response.json({ ok: true })
    }
    if (body.op === 'disconnect') {
      accounts = accounts.filter((item) => item.id !== body.account)
      selection = null
      return Response.json({ ok: true })
    }
    return new Response(null, { status: 400 })
  })
  mount(modelPlugin.agent!({ agent: profile, onChange: update }))
  await click('查看订阅账号')
  await see('当前模型 · test')
  await see('Mock account · 当前账号')
  fail = true
  await click('刷新账号')
  await see('订阅账号连接或设置失败，请检查授权后重试。')
  fail = false
  accounts = [account, { provider: chatgpt.id, id: 'three', label: 'Third' }]
  await click('刷新账号')
  await see('Third')
  await click('恢复默认模型')
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1))
  await click('断开账号', 0)
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2))
  expect(calls.filter((call) => call.body.op === 'disconnect')).toHaveLength(1)
})

it('refuses an authorization link outside the provider origin', async () => {
  handle((body) => {
    if (body.op === 'agent')
      return Response.json({ providers: [chatgpt], accounts: [], selection: null })
    if (body.op === 'login') return Response.json({ url: 'https://other.example/authorize' })
    return new Response(null, { status: 400 })
  })
  mount(modelPlugin.agent!({ agent: profile, onChange: update }))
  await click('查看订阅账号')
  await see(chatgpt.description)
  await click('Continue with ChatGPT')
  await see('订阅账号连接或设置失败，请检查授权后重试。')
})

it('saves the default profile from the keyboard without echoing the key', async () => {
  let savedProfile: typeof saved | null = null
  handle((body) => {
    if (body.op === 'overview') {
      return Response.json({ providers: [chatgpt], accounts: [], profile: savedProfile })
    }
    if (body.op === 'save-profile') {
      savedProfile = { baseURL: String(body.baseURL), model: String(body.model) }
      return Response.json({ profile: savedProfile })
    }
    return new Response(null, { status: 400 })
  })
  mount(modelPlugin.screen!({ onChange: update }))
  await shown('textbox', 'Base URL')
  await fill('Base URL', saved.baseURL)
  await fill('模型名称', ' ' + saved.model + ' ')
  await fillAfter('Base URL', ' private-fixture ')
  expect(exposed()).not.toContain('private-fixture')
  await press('{Enter}')
  await vi.waitFor(() => expect(update).toHaveBeenCalledWith(state))
  expect(calls.find((call) => call.body.op === 'save-profile')!.body).toEqual({
    op: 'save-profile',
    ...saved,
    apiKey: 'private-fixture',
  })
  expect(JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).not.toContain('private-fixture')
})

it.each([
  'not a URL',
  'http://models.example/v1',
  'ftp://localhost',
  'https://user:pass@example.com',
  'https://models.example/path?secret=1',
  'https://models.example/#fragment',
  'https://models.example:99999',
])('rejects the unsafe endpoint %s', async (baseURL) => {
  handle((body) =>
    body.op === 'overview'
      ? Response.json({ providers: [], accounts: [], profile: null })
      : new Response(null, { status: 400 }),
  )
  mount(modelPlugin.screen!({ onChange: update }))
  await shown('textbox', 'Base URL')
  await fill('Base URL', baseURL)
  await fillAfter('Base URL', 'secret')
  await fill('模型名称', 'model')
  await click('保存并启用')
  await see(/有效的 Base URL/)
  expect(calls.some((call) => call.body.op === 'save-profile')).toBe(false)
})

it('keeps a saved key only for the same endpoint and validates every field', async () => {
  let savedProfile: typeof saved | null = saved
  handle((body) => {
    if (body.op === 'overview') {
      return Response.json({ providers: [], accounts: [], profile: savedProfile })
    }
    if (body.op === 'save-profile') {
      savedProfile = { baseURL: String(body.baseURL), model: String(body.model) }
      return Response.json({ profile: savedProfile })
    }
    if (body.op === 'clear-profile') {
      savedProfile = null
      return Response.json({ ok: true })
    }
    return new Response(null, { status: 400 })
  })
  mount(modelPlugin.screen!({ onChange: update }))
  await holds('Base URL', saved.baseURL)
  await fill('模型名称', 'updated')
  await click('保存并启用')
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1))
  expect(calls.find((call) => call.body.op === 'save-profile')!.body).toEqual({
    op: 'save-profile',
    baseURL: saved.baseURL,
    model: 'updated',
  })
  calls = []
  await fillAfter('Base URL', 'for-the-original-url')
  await fill('Base URL', 'http://localhost:7788/v1')
  await press('{Tab}')
  await expect.poll(() => (document.activeElement as HTMLInputElement).value).toBe('')
  await click('保存并启用')
  await see(/有效的 API Key/)
  await fillAfter('Base URL', 'bad key')
  await click('保存并启用')
  await see(/有效的 API Key/)
  await fillAfter('Base URL', 'valid')
  await fill('模型名称', '   ')
  await click('保存并启用')
  await see('请填写模型名称。')
  expect(calls.some((call) => call.body.op === 'save-profile')).toBe(false)
  await fill('模型名称', 'local')
  await press('{Enter}')
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2))
  expect(calls.find((call) => call.body.op === 'save-profile')!.body).toEqual({
    op: 'save-profile',
    baseURL: 'http://localhost:7788/v1',
    model: 'local',
    apiKey: 'valid',
  })
  await click('清除默认模型')
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(3))
  expect(calls.some((call) => call.body.op === 'clear-profile')).toBe(true)
})

it('reports a failed overview load and ignores a late failure after closing', async () => {
  vi.stubGlobal('fetch', http)
  http.mockResolvedValueOnce(new Response(null, { status: 503 }))
  mount(modelPlugin.screen!({ onChange: update }))
  await see('模型设置或账号连接失败，请检查后重试。')
  close()
  const late = deferred<Response>()
  http.mockReturnValueOnce(late.promise)
  mount(modelPlugin.screen!({ onChange: update }))
  close()
  late.reject(Error('late'))
  await late.promise.catch(() => {})
  await Promise.resolve()
})

it('manages subscription accounts on the top-level screen and keeps errors private', async () => {
  let fail = false
  let foreign = false
  let accounts = [account]
  handle((body) => {
    if (fail) return new Response('private-detail', { status: 503 })
    if (body.op === 'overview') {
      return Response.json({ providers: [chatgpt], accounts, profile: saved })
    }
    if (body.op === 'login') {
      return Response.json({
        url: foreign
          ? 'https://other.example/authorize'
          : 'https://auth.openai.com/api/accounts/authorize?state=fixture',
      })
    }
    if (body.op === 'disconnect') {
      accounts = []
      return Response.json({ ok: true })
    }
    return new Response(null, { status: 400 })
  })
  mount(modelPlugin.screen!({ onChange: update }))
  await see(chatgpt.description)
  await click('Continue with ChatGPT')
  await see('打开 ChatGPT 授权页面')
  foreign = true
  await click('Continue with ChatGPT')
  await see('模型设置或账号连接失败，请检查后重试。')
  foreign = false
  await click('断开 Mock account')
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1))
  fail = true
  await click('Continue with ChatGPT')
  await see('模型设置或账号连接失败，请检查后重试。')
  expect(exposed()).not.toContain('private-detail')
})
