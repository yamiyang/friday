// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { DeleteBeingError, deleteBeing, loadPersonal, saveAgent, localConnection, type AgentProfile } from '../src/personal'
import { probe } from '../src/conversation/agent'

const friend: AgentProfile = {
  id: crypto.randomUUID(),
  name: '夏天',
  gender: '女',
  persona: '旅行写作者',
}
const first = { id: 'default', name: 'Friday', gender: '', persona: '' }
const state = { agents: [first, friend] }
const request = vi.fn<typeof fetch>()
afterEach(() => {
  request.mockReset()
  vi.unstubAllGlobals()
  localStorage.clear()
  history.replaceState(null, '', '/')
})
it('uses one stable browser capability and keeps Being-reported models optional', async () => {
  vi.stubGlobal('fetch', request)
  request.mockResolvedValueOnce(Response.json({ agents: [] }))
  expect(await loadPersonal()).toEqual({ agents: [] })
  const headers = request.mock.calls[0]![1]!.headers as Record<string, string>
  expect(headers.Authorization).toMatch(/^Bearer [a-f0-9-]{36}$/)
  request.mockResolvedValueOnce(Response.json(state))
  expect(await saveAgent('create', friend)).toEqual(state)
  expect(request.mock.calls.map(([url, opts]) => [url, JSON.parse(String(opts!.body))])).toEqual([
    ['/local/v1/state', {}],
    ['/local/v1/agents', { op: 'create', agent: friend }],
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
  expect(JSON.stringify(localStorage)).not.toContain('Bearer')
  const conn = localConnection(first)
  expect(conn.config.url).toBe(location.origin + '/local/default')
  expect('Bearer ' + conn.config.token).toBe(headers.Authorization)
  expect(conn.info).toEqual({ name: first.name })
  const persona = localConnection({ ...friend, model: 'small' })
  expect(persona.config.url).toBe(location.origin + '/local/' + friend.id)
  expect(persona.info).toEqual({ name: friend.name, model: 'small' })
  const reported = { ...persona.info, tools: ['native.observed'] }
  request.mockResolvedValueOnce(Response.json(reported))
  expect(await probe(persona.config)).toEqual(reported)
  expect(request.mock.calls.at(-1)![1]!.referrerPolicy).toBe('same-origin')
  request.mockResolvedValueOnce(Response.json({ name: first.name, tools: [] }))
  expect(await probe(conn.config)).toEqual({ name: first.name, tools: [] })
})
it('rejects failed requests and unexpected profile data', async () => {
  vi.stubGlobal('fetch', request)
  for (const response of [
    new Response('error', { status: 403 }),
    Response.json({}),
    Response.json({ agents: [{ ...friend, id: '../agent' }] }),
    Response.json({ agents: [{ ...friend, model: 42 }] }),
  ]) {
    request.mockResolvedValueOnce(response)
    await expect(loadPersonal()).rejects.toThrow()
  }
})

it('consumes only a valid one-time browser link before I/O and coalesces concurrent state reads', async () => {
  const ticket = crypto.randomUUID()
  history.replaceState({ tab: 2 }, '', '/chat?view=1#/link?ticket=' + ticket)
  vi.stubGlobal('fetch', request)
  request.mockImplementationOnce(async () => {
    expect(location.hash).toBe('')
    return Response.json(state)
  })
  const first = loadPersonal()
  expect(location.pathname + location.search + location.hash).toBe('/chat?view=1')
  expect(history.state).toEqual({ tab: 2 })
  const second = loadPersonal()
  expect(request).toHaveBeenCalledOnce()
  expect(await Promise.all([first, second])).toEqual(Array(2).fill(state))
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


it('deletes a Being with DELETE and reports explicit error codes', async () => {
  vi.stubGlobal('fetch', request)
  request.mockResolvedValueOnce(Response.json({ ok: true }))
  expect(await deleteBeing(friend.id)).toEqual({ ok: true })
  const [url, options] = request.mock.calls[0]!
  expect(url).toBe('/local/v1/being/' + encodeURIComponent(friend.id))
  expect(options).toMatchObject({
    method: 'DELETE',
    credentials: 'omit',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
  })
  expect(new Headers(options!.headers).get('authorization')).toMatch(/^Bearer /)
  request.mockResolvedValueOnce(Response.json({ error: 'LAST_BEING' }, { status: 409 }))
  await expect(deleteBeing(friend.id)).rejects.toBeInstanceOf(DeleteBeingError)
  request.mockResolvedValueOnce(Response.json({ error: 'LAST_BEING' }, { status: 409 }))
  await expect(deleteBeing(friend.id)).rejects.toMatchObject({ code: 'LAST_BEING' })
  request.mockResolvedValueOnce(new Response('bad', { status: 500 }))
  await expect(deleteBeing(friend.id)).rejects.toMatchObject({ code: 'DELETE_FAILED' })
})
