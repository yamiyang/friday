// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import {
  loadPersonal,
  inheritModel,
  saveModel,
  resetModel,
  saveFriends,
  savePrimary,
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
  history.replaceState(null, '', '/')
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
    Response.json({ ...state, agent: 'unknown' }),
    Response.json({ model: null, friends: [{ ...friend, id: '../agent' }] }),
    Response.json({ model: { baseURL: 'host' }, friends: [] }),
  ]) {
    request.mockResolvedValueOnce(response)
    await expect(loadPersonal()).rejects.toThrow()
  }
})

it('restores local model inheritance with the same capability and no API key', async () => {
  vi.stubGlobal('fetch', request)
  request.mockResolvedValueOnce(Response.json({ ...state, agent: 'available' }))
  expect((await loadPersonal()).agent).toBe('available')
  request.mockResolvedValueOnce(Response.json({ ...state, agent: 'linked', model: config }))
  expect(await inheritModel()).toEqual({ ...state, agent: 'linked' })
  expect(request.mock.calls[1]).toEqual([
    '/local/v1/inherit',
    expect.objectContaining({
      method: 'POST',
      mode: 'same-origin',
      body: '{}',
      headers: request.mock.calls[0]![1]!.headers,
    }),
  ])
})

it('consumes only a valid one-time browser link before I/O and coalesces concurrent state reads', async () => {
  const ticket = crypto.randomUUID()
  history.replaceState({ tab: 2 }, '', '/chat?view=1#/link?ticket=' + ticket)
  vi.stubGlobal('fetch', request)
  request.mockImplementationOnce(async () => {
    expect(location.hash).toBe('')
    return Response.json({ ...state, agent: 'linked' })
  })
  const first = loadPersonal()
  expect(location.pathname + location.search + location.hash).toBe('/chat?view=1')
  expect(history.state).toEqual({ tab: 2 })
  const second = loadPersonal()
  expect(request).toHaveBeenCalledOnce()
  expect(await Promise.all([first, second])).toEqual(Array(2).fill({ ...state, agent: 'linked' }))
  const [url, options] = request.mock.calls[0]!
  expect(url).toBe('/local/v1/state')
  expect(options).toMatchObject({
    method: 'POST',
    body: '{}',
    headers: { 'X-Friday-Link': ticket },
  })
  expect(new Headers(options!.headers).get('authorization')).not.toContain(ticket)
  expect(JSON.stringify(localStorage)).not.toContain(ticket)
  request.mockResolvedValueOnce(Response.json(state))
  await loadPersonal()
  expect(new Headers(request.mock.calls[1]![1]!.headers).has('X-Friday-Link')).toBe(false)
})

it('never retries a one-time ticket on a later state load after failure', async () => {
  vi.stubGlobal('fetch', request)
  history.replaceState(null, '', '/#/link?ticket=' + crypto.randomUUID())
  request.mockResolvedValueOnce(new Response(null, { status: 403 }))
  await expect(loadPersonal()).rejects.toThrow('Local settings unavailable')
  expect(location.hash).toBe('')
  request.mockResolvedValueOnce(Response.json(state))
  expect(await loadPersonal()).toEqual(state)
  expect(new Headers(request.mock.calls[1]![1]!.headers).has('X-Friday-Link')).toBe(false)
})

it.each([
  '#/add?u=friend',
  '#/link?ticket=invalid',
  '#/link?ticket=' + crypto.randomUUID() + '&more=1',
  '#/link?ticket=ec005631-9d6b-1c3c-9700-343d6387366f',
  '#/link?ticket=ec005631-9d6b-4c3c-1700-343d6387366f',
])('preserves unrelated or malformed fragment %s', async (hash) => {
  history.replaceState(null, '', '/' + hash)
  vi.stubGlobal('fetch', request)
  request.mockResolvedValueOnce(Response.json(state))
  await loadPersonal()
  expect(location.hash).toBe(hash)
  expect(new Headers(request.mock.calls[0]![1]!.headers).has('X-Friday-Link')).toBe(false)
})

const primary = {
  id: 'default',
  name: 'Nimbus',
  gender: '',
  persona: 'Tutor',
  memory: 'private note',
  skills: ['write'],
  mcp: ['library'],
}
const catalog = {
  skills: [{ id: 'write', name: 'Write' }],
  mcp: [{ id: 'library', name: 'Library' }],
}
it('round-trips the default profile independently and exposes only public connection details', async () => {
  vi.stubGlobal('fetch', request)
  const full = { ...state, primary, catalog }
  request.mockResolvedValueOnce(Response.json(full))
  const saved = await savePrimary(primary)
  expect(saved).toEqual(full)
  expect(request).toHaveBeenCalledExactlyOnceWith(
    '/local/v1/friends',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ primary }),
    }),
  )
  const local = localConnection(saved)!
  expect(local.info).toEqual({ name: 'Nimbus', model: model.model, tools: ['mcp.library'] })
  expect(local.config.url).toBe(location.origin + '/local/default')
  expect(JSON.stringify(local)).not.toContain(primary.memory)
  expect(localConnection(saved, friend)!.info.name).toBe(friend.name)
  expect(localConnection(state)!.info.name).toBe('Friday Agent')
})

it('rejects invalid default ids, oversized memory, malformed catalog entries and duplicate grants', async () => {
  vi.stubGlobal('fetch', request)
  for (const extra of [
    { primary: friend },
    { friends: [primary] },
    { primary: { ...primary, memory: 'm'.repeat(4001) } },
    { friends: [{ ...friend, mcp: ['a', 'a'] }] },
    { primary: { ...primary, skills: ['../bad'] } },
    { catalog: { ...catalog, skills: [{ id: 'invalid id', name: 'Read' }] } },
    { catalog: { ...catalog, mcp: [...catalog.mcp, ...catalog.mcp] } },
  ]) {
    request.mockResolvedValueOnce(Response.json({ ...state, ...extra }))
    await expect(loadPersonal()).rejects.toThrow()
  }
})

it('projects a local tool list for each profile using only present capabilities', async () => {
  vi.stubGlobal('fetch', request)
  const local = { exec: true, trust: false, workspace: '/work/shared' }
  request.mockResolvedValueOnce(Response.json({ ...state, primary, catalog, local }))
  const data = await loadPersonal()
  expect(data.local).toEqual(local)
  expect(localConnection(data)?.info.tools).toEqual([
    'fs.read',
    'fs.write',
    'sandbox.exec',
    'mcp.library',
  ])
  expect(localConnection(data, friend)?.info.tools).toEqual(['fs.read', 'fs.write', 'sandbox.exec'])
  expect(
    localConnection(
      { ...data, local: { exec: false, trust: true } },
      { ...friend, mcp: ['removed'] },
    )?.info.tools,
  ).toEqual(['fs.read', 'fs.write'])
  expect(localConnection({ ...data, catalog: undefined })?.info.tools).toEqual([
    'fs.read',
    'fs.write',
    'sandbox.exec',
  ])
  expect(localConnection({ ...data, local: undefined })?.info.tools).toEqual(['mcp.library'])
})
