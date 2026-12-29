// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import {
  loadPersonal,
  saveModel,
  resetModel,
  saveFriends,
  localConnection,
  type Friend,
} from '../src/personal'
import { probe } from '../src/agent'

const friend: Friend = {
  id: crypto.randomUUID(),
  name: '夏天',
  gender: '女',
  persona: '旅行写作者',
}
const config = {
  baseURL: 'https://model.invalid/v1',
  apiKey: 'password-for-testing',
  model: 'small',
}
const model = { baseURL: config.baseURL, model: 'small' }
const state = { model, friends: [friend] }
const request = vi.fn<typeof fetch>()
afterEach(() => {
  request.mockReset()
  vi.unstubAllGlobals()
  localStorage.clear()
})
it('uses one stable browser capability and never stores or returns the model key', async () => {
  vi.stubGlobal('fetch', request)
  request.mockResolvedValueOnce(Response.json({ model: null, friends: [] }))
  expect(await loadPersonal()).toEqual({ model: null, friends: [] })
  const headers = request.mock.calls[0]![1]!.headers as Record<string, string>
  expect(headers.Authorization).toMatch(/^Bearer [a-f0-9-]{36}$/)
  request.mockResolvedValueOnce(Response.json({ ...state, model: config }))
  expect(await saveModel(config)).toEqual(state)
  request.mockResolvedValueOnce(Response.json(state))
  expect(await saveFriends([friend])).toEqual(state)
  request.mockResolvedValueOnce(Response.json({ model: null, friends: [friend] }))
  expect(await resetModel()).toEqual({ model: null, friends: [friend] })
  expect(request.mock.calls.map(([url, opts]) => [url, JSON.parse(String(opts!.body))])).toEqual([
    ['/local/v1/state', {}],
    ['/local/v1/model', config],
    ['/local/v1/friends', { friends: [friend] }],
    ['/local/v1/reset', {}],
  ])
  for (const [, options] of request.mock.calls)
    expect(options).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers,
    })
  expect(JSON.stringify(localStorage)).not.toContain(config.apiKey)
  const conn = localConnection(state)
  expect(conn!.config.url).toBe(location.origin + '/local/default')
  expect('Bearer ' + conn!.config.token).toBe(headers.Authorization)
  const persona = localConnection(state, friend)!
  expect(persona.config.url).toBe(location.origin + '/local/' + friend.id)
  expect(persona.info).toEqual({ name: friend.name, model: 'small', tools: [] })
  expect(localConnection({ model: null, friends: [] })).toBeUndefined()
  request.mockResolvedValueOnce(Response.json(persona.info))
  await probe(persona.config)
  expect(request.mock.calls.at(-1)![1]!.referrerPolicy).toBe('same-origin')
})
it('rejects failed requests and unexpected profile data', async () => {
  vi.stubGlobal('fetch', request)
  for (const response of [
    new Response('error', { status: 403 }),
    Response.json({}),
    Response.json({ model: null, friends: [{ ...friend, id: '../agent' }] }),
    Response.json({ model: { baseURL: 'host' }, friends: [] }),
  ]) {
    request.mockResolvedValueOnce(response)
    await expect(loadPersonal()).rejects.toThrow()
  }
})
