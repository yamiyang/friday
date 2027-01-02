import { afterEach, expect, it, vi } from 'vitest'
import {
  createGroup,
  groupSessionSummary,
  listGroups,
  markReadGroup,
  parseGroupSession,
  readGroup,
  renameGroup,
  sendGroup,
  type GroupSummary,
} from '../src/groups'

const id = 'a'.repeat(64)
const summary: GroupSummary = {
  id,
  title: '读书会',
  members: [
    { id: 'owner', name: 'Owner', kind: 'human', role: 'owner' },
    { id: 'default', name: 'Friday', kind: 'being', role: 'participant' },
    { id: 'ann', name: 'Ann', kind: 'human', role: 'participant' },
    { id: 'watcher', name: 'Watcher', kind: 'agent', role: 'observer', address: 'x' },
  ],
  unread: 1,
  lastMessage: 'hello',
  lastAt: 1700000000000,
  createdAt: 1,
  updatedAt: 2,
}
const message = {
  id: 'm1',
  groupId: id,
  senderId: 'default',
  senderName: 'Friday',
  senderKind: 'agent',
  role: 'assistant',
  text: 'hello',
  urgent: true,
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

it('parses group session ids and converts group summaries to unified sessions', () => {
  expect(parseGroupSession('group:' + id)).toBe(id)
  expect(parseGroupSession('group:bad')).toBeUndefined()
  expect(parseGroupSession('a2a:Friday:room')).toBeUndefined()
  expect(groupSessionSummary(summary)).toEqual({
    id: 'group:' + id,
    kind: 'group',
    title: '读书会',
    participants: [
      { kind: 'human', id: 'owner', name: 'Owner', principalId: 'owner' },
      { kind: 'agent', id: 'default', name: 'Friday', principalId: 'default' },
      { kind: 'human', id: 'ann', name: 'Ann', principalId: 'ann' },
      { kind: 'agent', id: 'watcher', name: 'Watcher', principalId: 'watcher' },
    ],
    members: [
      { actorId: 'owner', role: 'participant' },
      { actorId: 'default', role: 'participant' },
      { actorId: 'ann', role: 'participant' },
      { actorId: 'watcher', role: 'observer' },
    ],
    lastMessage: 'hello',
    unread: 1,
    status: 'idle',
  })
})

it('lists, creates, reads, sends, renames and marks groups read', async () => {
  const requests: { url: string; body: object }[] = []
  const fetchMock = setup(async (url, init) => {
    const input = body(init)
    requests.push({ url, body: input })
    if (input.op === 'list') return Response.json({ groups: [summary] })
    if (input.op === 'create') return Response.json({ group: summary, invite: 'http://invite' })
    if (input.op === 'read') return Response.json({ messages: [message] })
    if (input.op === 'rename') return Response.json({ group: { ...summary, title: 'New' } })
    return Response.json({ ok: true })
  })
  await expect(listGroups()).resolves.toEqual([summary])
  await expect(createGroup('读书会', [{ id: 'ann', name: 'Ann', kind: 'human' }])).resolves.toEqual({
    group: summary,
    invite: 'http://invite',
  })
  const controller = new AbortController()
  await expect(readGroup(id, controller.signal)).resolves.toEqual([message])
  await expect(sendGroup(id, 'hello')).resolves.toBe(true)
  await expect(renameGroup(id, 'New')).resolves.toMatchObject({ title: 'New' })
  await expect(markReadGroup(id)).resolves.toBe(true)
  expect(requests).toEqual([
    { url: '/local/v1/groups', body: { op: 'list' } },
    {
      url: '/local/v1/groups',
      body: { op: 'create', title: '读书会', members: [{ id: 'ann', name: 'Ann', kind: 'human' }] },
    },
    { url: '/local/v1/groups', body: { op: 'read', group: id } },
    { url: '/local/v1/groups', body: { op: 'send', group: id, text: 'hello' } },
    { url: '/local/v1/groups', body: { op: 'rename', group: id, title: 'New' } },
    { url: '/local/v1/groups', body: { op: 'markRead', group: id } },
  ])
  expect(fetchMock).toHaveBeenCalledTimes(6)
})

it('reports request failures, invalid responses and aborts', async () => {
  const fetchMock = setup(() => Response.json({ error: 'x' }, { status: 503 }))
  await expect(listGroups()).rejects.toThrow('Groups unavailable')
  fetchMock.mockResolvedValueOnce(Response.json({ groups: [{ bad: true }] }))
  await expect(listGroups()).rejects.toThrow()
  fetchMock.mockResolvedValueOnce(Response.json({ messages: [message] }))
  await expect(readGroup(id, AbortSignal.abort())).rejects.toThrow()
  fetchMock.mockResolvedValueOnce(Response.json({ messages: [] }))
  await expect(readGroup(id)).resolves.toEqual([])
})
