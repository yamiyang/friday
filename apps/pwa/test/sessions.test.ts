import { afterEach, expect, it, vi } from 'vitest'
import { parseA2ASession, parseLocalSession, createUnifiedSessions } from '../src/sessions'

const summary = {
  id: 'local:default:s1',
  kind: 'human',
  title: 'Topic',
  goal: 'Goal',
  participants: [{ kind: 'human', id: 'self', principalId: 'self', name: '我' }],
  members: [],
  unread: 1,
  status: 'idle',
  lastMessage: 'hello',
}
const message = {
  id: 'm1',
  senderId: 'self',
  senderName: '我',
  senderKind: 'human',
  role: 'user',
  text: 'hello',
  at: 1700000000000,
}

function setup(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  })
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => handler(String(input), init))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}
const body = (init?: RequestInit) => JSON.parse(String(init?.body))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('parses only well-formed local session ids', () => {
  expect(parseLocalSession('local:default:s1')).toEqual({ agentId: 'default', session: 's1' })
  expect(parseA2ASession('a2a:Friday%20%E5%91%A8%E4%BA%94:a%3Ab')).toEqual({
    beingName: 'Friday 周五',
    session: 'a:b',
  })
  for (const value of ['', 'local:default:s1', 'a2a:', 'a2a:Friday:', 'a2a::s', 'a2a:%E0%A4%A:s'])
    expect(parseA2ASession(value)).toBeUndefined()
  expect(parseLocalSession('local:a:b:c')).toEqual({ agentId: 'a:b', session: 'c' })
  for (const value of ['', 'a2a:x:y', 'local:', 'local::s', 'local:a:'])
    expect(parseLocalSession(value)).toBeUndefined()
})

it('lists, reads, stops and interjects through the generic session endpoint', async () => {
  const requests: { url: string; body: object }[] = []
  const fetchMock = setup(async (url, init) => {
    const input = body(init)
    requests.push({ url, body: input })
    if (input.op === 'list') return Response.json({ items: [summary] })
    if (input.op === 'read') return Response.json({ messages: [message] })
    return Response.json({ ok: input.op !== 'stop' || input.session === 'local:default:s1' })
  })
  const sessions = createUnifiedSessions()
  expect(sessions.loading.value).toBe(false)
  await sessions.refresh()
  expect(sessions.items.value).toEqual([summary])
  expect(sessions.failed.value).toBe(false)
  expect(sessions.loading.value).toBe(false)
  await expect(sessions.read('local:default:s1')).resolves.toEqual([message])
  await expect(sessions.stop('local:default:s1')).resolves.toBe(true)
  await expect(sessions.stop('local:default:s2')).resolves.toBe(false)
  await expect(sessions.interject('local:default:s1', 'note')).resolves.toBe(true)
  await expect(sessions.rename('local:default:s1', 'New title')).resolves.toBe(true)
  expect(requests.map(({ body }) => body)).toEqual([
    { op: 'list' },
    { op: 'read', session: 'local:default:s1' },
    { op: 'stop', session: 'local:default:s1' },
    { op: 'stop', session: 'local:default:s2' },
    { op: 'interject', session: 'local:default:s1', text: 'note' },
    { op: 'rename', session: 'local:default:s1', title: 'New title' },
  ])
  expect(requests.every(({ url }) => url === '/local/v1/sessions')).toBe(true)
  expect(fetchMock).toHaveBeenCalledTimes(6)
})

it('reports list failures without dropping previous items and validates responses', async () => {
  const fetchMock = setup(() => Response.json({ items: [summary] }))
  const sessions = createUnifiedSessions()
  await sessions.refresh()
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'x' }, { status: 503 }))
  await sessions.refresh()
  expect(sessions.failed.value).toBe(true)
  expect(sessions.items.value).toEqual([summary])
  fetchMock.mockResolvedValueOnce(Response.json({ items: [{ bad: true }] }))
  await expect(sessions.read('x')).rejects.toThrow()
  fetchMock.mockResolvedValueOnce(new Response('not json'))
  await expect(sessions.stop('x')).rejects.toThrow()
  fetchMock.mockResolvedValueOnce(Response.json({ messages: [] }))
  await expect(sessions.read('x', new AbortController().signal)).resolves.toEqual([])
})


it('routes group sessions through the group endpoint', async () => {
  const requests: { url: string; body: object }[] = []
  const group = 'a'.repeat(64)
  const groupMessage = {
    id: 'g1',
    groupId: group,
    senderId: 'default',
    senderName: 'Friday',
    senderKind: 'agent',
    role: 'assistant',
    text: '群消息',
    urgent: true,
    at: 1700000000000,
  }
  setup(async (url, init) => {
    const input = body(init)
    requests.push({ url, body: input })
    if (input.op === 'read') return Response.json({ messages: [groupMessage] })
    if (input.op === 'rename')
      return Response.json({
        group: {
          id: group,
          title: 'New',
          members: [{ id: 'owner', name: 'Owner', kind: 'human', role: 'owner' }],
          unread: 0,
          lastMessage: '',
          lastAt: 0,
          createdAt: 1,
          updatedAt: 2,
        },
      })
    return Response.json({ ok: true })
  })
  const sessions = createUnifiedSessions()
  await expect(sessions.read('group:' + group)).resolves.toEqual([groupMessage])
  await expect(sessions.stop('group:' + group)).resolves.toBe(false)
  await expect(sessions.interject('group:' + group, 'hi')).resolves.toBe(true)
  await expect(sessions.rename('group:' + group, 'New')).resolves.toBe(true)
  await expect(sessions.markRead('group:' + group)).resolves.toBe(true)
  await expect(sessions.markRead('local:default:s1')).resolves.toBe(true)
  expect(requests).toEqual([
    { url: '/local/v1/groups', body: { op: 'read', group } },
    { url: '/local/v1/groups', body: { op: 'send', group, text: 'hi' } },
    { url: '/local/v1/groups', body: { op: 'rename', group, title: 'New' } },
    { url: '/local/v1/groups', body: { op: 'markRead', group } },
  ])
})


it('archives and restores A2A sessions through the generic session endpoint', async () => {
  const requests: { url: string; body: object }[] = []
  setup(async (url, init) => {
    const input = body(init)
    requests.push({ url, body: input })
    if (input.op === 'archived') return Response.json({ items: [summary] })
    return Response.json({ ok: true })
  })
  const sessions = createUnifiedSessions()
  await expect(sessions.archive('a2a:Friday:room')).resolves.toBe(true)
  await expect(sessions.unarchive('a2a:Friday:room')).resolves.toBe(true)
  await expect(sessions.archived()).resolves.toEqual([summary])
  expect(requests).toEqual([
    { url: '/local/v1/sessions', body: { op: 'archive', session: 'a2a:Friday:room' } },
    { url: '/local/v1/sessions', body: { op: 'unarchive', session: 'a2a:Friday:room' } },
    { url: '/local/v1/sessions', body: { op: 'archived' } },
  ])
})

it('polls the unified list while enabled and stops cleanly', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    let calls = 0
    setup(async () => {
      calls++
      return Response.json({ items: [summary] })
    })
    const sessions = createUnifiedSessions()
    sessions.startPolling()
    sessions.startPolling()
    await vi.advanceTimersByTimeAsync(2000)
    await vi.waitFor(() => expect(calls).toBe(1))
    sessions.stopPolling()
    sessions.stopPolling()
    await vi.advanceTimersByTimeAsync(4000)
    expect(calls).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})
