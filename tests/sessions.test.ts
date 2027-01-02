import { expect, test, vi } from 'vitest'
import {
  localSessionId,
  normalizeRuntimeMessages,
  normalizeRuntimeSessions,
  parseSessionId,
  runtimeSessionId,
  runtimeSessionSource,
  time,
} from '../server/sessions'

test('session ids round-trip and reject malformed values', () => {
  expect(parseSessionId(localSessionId('default', 's1'))).toEqual({
    source: 'local',
    agentId: 'default',
    session: 's1',
  })
  const runtime = runtimeSessionId('Friday 周五', 'a:b')
  expect(runtime).toBe('a2a:Friday%20%E5%91%A8%E4%BA%94:a%3Ab')
  expect(parseSessionId(runtime)).toEqual({
    source: 'a2a',
    beingName: 'Friday 周五',
    session: 'a:b',
  })
  for (const invalid of [
    '',
    'other:x',
    'local:',
    'local:default:',
    'local::s',
    'a2a:',
    'a2a::s',
    'a2a:Friday:',
    'a2a:%E0%A4%A:s',
  ])
    expect(parseSessionId(invalid)).toBeUndefined()
})

test('session runtime prefers a namespace and otherwise calls runtime IPC operations', async () => {
  const call = vi.fn(async (command: unknown) => ({ command }))
  const source = runtimeSessionSource({ call })
  await source.list('Friday')
  await source.read('Friday', 's')
  await source.stop('Friday', 's')
  await source.interject('Friday', 's', 'hi', 'a1')
  expect(call.mock.calls.map(([command]) => command)).toEqual([
    { op: 'sessions.list', name: 'Friday' },
    { op: 'sessions.read', name: 'Friday', session: 's' },
    { op: 'sessions.stop', name: 'Friday', session: 's' },
    { op: 'sessions.interject', name: 'Friday', session: 's', text: 'hi', to: 'a1' },
  ])
  const sessions = {
    list: vi.fn(async () => ['one']),
    read: vi.fn(async () => ['m']),
    stop: vi.fn(async () => true),
    interject: vi.fn(async () => false),
  }
  const namespace = runtimeSessionSource({ call, sessions })
  await expect(namespace.list('Friday')).resolves.toEqual(['one'])
  await expect(namespace.read('Friday', 's')).resolves.toEqual(['m'])
  await expect(namespace.stop('Friday', 's')).resolves.toBe(true)
  await expect(namespace.interject('Friday', 's', 'hi', 'a1')).resolves.toBe(false)
  expect(sessions.list).toHaveBeenCalledWith('Friday')
  expect(sessions.read).toHaveBeenCalledWith('Friday', 's')
  expect(sessions.stop).toHaveBeenCalledWith('Friday', 's')
  expect(sessions.interject).toHaveBeenCalledWith('Friday', 's', 'hi', 'a1')
  expect(runtimeSessionSource({ sessions }).rename).toBeUndefined()
  const named = {
    ...sessions,
    rename: vi.fn(async () => false),
  }
  const withRename = runtimeSessionSource({ call, sessions: named })
  await expect(withRename.rename!('Friday', 's', '新名字')).resolves.toBe(false)
  expect(named.rename).toHaveBeenCalledWith('Friday', 's', '新名字')
  const callRename = runtimeSessionSource({ call, sessions })
  await callRename.rename!('Friday', 's', 'IPC')
  expect(call).toHaveBeenLastCalledWith({ op: 'sessions.rename', name: 'Friday', session: 's', title: 'IPC' })
  expect(runtimeSessionSource({}).rename).toBeUndefined()
})

test('normalizes runtime sessions with defaults, seconds and schedule fields', () => {
  const result = normalizeRuntimeSessions(
    {
      items: [
        null,
        {},
        {
          id: 'one',
          title: 'Project',
          goal: 'Ship it',
          kind: 'group',
          participants: [
            'Ivy',
            null,
            { id: '', kind: 'human' },
            { id: 'me', kind: 'human', name: 'Me' },
            { kind: 'agent', id: 'Anon' },
            { kind: 'human', id: 'ownerless', principalId: '' },
          ],
          members: [{ actorId: 'me', role: 'observer' }, { actorId: 'x', role: 'owner' }, null, { actorId: '' }],
          lastMessage: { text: 'hello', senderId: 'Ivy', senderName: 'Ivy', at: 1700000000 },
          unread: 2.9,
          status: 'stopped',
          nextCheckAt: 1700000100,
          interest: 0.4,
          relevance: 0.8,
        },
        {
          session: 'two',
          goal: 'No title',
          kind: 'human',
          lastMessage: 'preview',
          updatedAt: 1700000200,
          unread: -1,
          status: 'unknown',
          nextCheckAt: 'bad',
        },
        { session: 'three', lastMessage: { content: 'from content' }, participants: [], status: 'failed', schedule: { nextCheckAt: 1700000300, interest: 0.1, relevance: 0.2 } },
      ],
    },
    'Friday',
  )
  expect(result).toHaveLength(3)
  expect(result[0]!.summary).toMatchObject({
    id: 'one',
    kind: 'group',
    title: 'Project',
    goal: 'Ship it',
    participants: [
      { kind: 'agent', id: 'Ivy', name: 'Ivy', principalId: 'Ivy' },
      { kind: 'human', id: 'me', name: 'Me', principalId: 'me' },
      { kind: 'agent', id: 'Anon', name: 'Anon', principalId: 'owner' },
      { kind: 'human', id: 'ownerless', name: 'ownerless', principalId: 'ownerless' },
    ],
    members: [{ actorId: 'me', role: 'observer' }],
    lastMessage: 'hello',
    unread: 2,
    status: 'stopped',
    nextCheckAt: 1700000100000,
    interest: 0.4,
    relevance: 0.8,
  })
  expect(result[1]!.summary).toMatchObject({
    id: 'two',
    kind: 'human',
    title: 'No title',
    participants: [
      { kind: 'human', id: 'self', name: '我' },
      { kind: 'agent', id: 'Friday', name: 'Friday' },
    ],
    lastMessage: 'preview',
    unread: 0,
    status: 'idle',
  })
  expect(result[1]!.summary.nextCheckAt).toBeUndefined()
  expect(result[2]!.summary).toMatchObject({ title: 'three', status: 'idle', lastMessage: 'from content', nextCheckAt: 1700000300000, interest: 0.1, relevance: 0.2 })

  expect(normalizeRuntimeSessions([{ session: 'arr' }], 'Friday')[0]!.summary.title).toBe('arr')
  expect(normalizeRuntimeSessions(null, 'Friday')).toEqual([])
  expect(normalizeRuntimeSessions({ items: 'no' }, 'Friday')).toEqual([])
})

test('normalizes runtime messages and drops malformed entries', () => {
  const result = normalizeRuntimeMessages(
    {
      messages: [
        null,
        {},
        { id: 'm1', text: 'hello', at: 1700000000 },
        { id: 'm2', senderId: 'self', content: 'mine', role: 'user', senderKind: 'human', at: 1700000001000 },
        { id: 'm3', senderId: 'Friday', senderName: 'Friday', parts: [{ type: 'status', state: 'done' }], createdAt: 1700000002 },
        { id: 'm4', senderId: 'owner', senderName: 'Owner', text: 'to ivy', to: 'ivy', role: 'user', senderKind: 'human', at: 1700000003000 },
        { id: '', parts: [{ type: 'bad' }] },
      ],
    },
    'Friday',
  )
  expect(result).toEqual([
    {
      id: 'm1',
      senderId: 'being',
      senderName: 'being',
      senderKind: 'agent',
      role: 'assistant',
      text: 'hello',
      at: 1700000000000,
    },
    {
      id: 'm2',
      senderId: 'self',
      senderName: '我',
      senderKind: 'human',
      role: 'user',
      text: 'mine',
      at: 1700000001000,
    },
    {
      id: 'm3',
      senderId: 'Friday',
      senderName: 'Friday',
      senderKind: 'agent',
      role: 'assistant',
      text: '',
      parts: [{ type: 'status', state: 'done' }],
      at: 1700000002000,
    },
    {
      id: 'm4',
      senderId: 'owner',
      senderName: 'Owner',
      senderKind: 'human',
      role: 'user',
      text: 'to ivy',
      to: 'ivy',
      at: 1700000003000,
    },
  ])
  expect(normalizeRuntimeMessages([{ id: 'arr', text: 'x' }], 'Friday')).toHaveLength(1)
  expect(normalizeRuntimeMessages('bad', 'Friday')).toEqual([])
  expect(normalizeRuntimeMessages({ messages: 'bad' }, 'Friday')).toEqual([])
  expect(time(undefined)).toBe(0)
  expect(time(1.234)).toBe(1234)
  expect(time(1700000000123)).toBe(1700000000123)
})
