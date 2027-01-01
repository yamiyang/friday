import { afterEach, expect, it, vi } from 'vitest'
import { createConversations } from '../src/conversation/conversations'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('opens an explicit session, aborts a previous read and isolates history lookup by session', async () => {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  })
  const pending: { resolve(value: Response): void; signal?: AbortSignal }[] = []
  const fetchMock = vi.fn<typeof fetch>((_input, init) => {
    const entry: { resolve(value: Response): void; signal?: AbortSignal } = {
      resolve: () => {},
      signal: init?.signal ?? undefined,
    }
    const promise = new Promise<Response>((resolve) => {
      entry.resolve = resolve
    })
    pending.push(entry)
    return promise
  })
  vi.stubGlobal('fetch', fetchMock)
  const conversations = createConversations(() => undefined)
  conversations.openSession('agent', 's1')
  expect(conversations.threads.value.agent).toMatchObject({ session: 's1', read: 'loading' })
  expect(conversations.historyFor('agent', undefined, 's2')).toMatchObject({
    session: 's2',
    read: undefined,
  })
  conversations.openSession('agent', 's1')
  expect(fetchMock).toHaveBeenCalledTimes(1)
  conversations.openSession('agent', 's2')
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(pending[0]!.signal?.aborted).toBe(true)
  expect(pending[1]!.signal?.aborted).toBe(false)
  pending[0]!.resolve(Response.json({ messages: [] }))
  pending[1]!.resolve(Response.json({ messages: [] }))
  await vi.waitFor(() =>
    expect(conversations.threads.value.agent?.read).toBeUndefined(),
  )
  expect(conversations.historyFor('agent', undefined, 's2').session).toBe('s2')
  expect(conversations.historyFor('agent', 'latest', 's1').session).toBe('s1')
  expect(conversations.historyFor('agent', 'latest').session).toBeUndefined()
  conversations.dispose()
})
