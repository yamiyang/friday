import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { expect, onTestFinished, test, vi } from 'vitest'
import { createBridge, type Sender } from '../src/index'
const session = randomUUID(),
  token = randomUUID(),
  apiKey = randomUUID()
const done = { type: 'done' as const, output: 'ok' }
const result = done
const tool = { type: 'tool' as const, name: 'arbitrary', args: { value: apiKey }, id: randomUUID() }
function connection() {
  const chunks: string[] = []
  const res = Object.assign(new EventEmitter(), {
    writeHead: vi.fn(),
    destroyed: false,
    write: (v: string) => chunks.push(v),
    end: vi.fn((v: string) => chunks.push(v)),
  })
  return { res, lines: () => chunks.map((v) => JSON.parse(v)) }
}
function fixture(send: Sender, options = {}) {
  const event = vi.fn(),
    finish = vi.fn(),
    begin = vi.fn(() => ({ event, finish }))
  const { res, lines } = connection()
  const bridge = createBridge({ send, history: { begin }, apiKey, token, ...options })
  const run = () => bridge.run(session, 'hello ' + token, res as unknown as ServerResponse)
  return { begin, event, finish, run, lines, res, bridge }
}
test('only relays the original user message and runtime events, with an inert redacted archive', async () => {
  const f = fixture(async (id, user, emit, signal) => {
    expect(id).toBe(session)
    expect(user).toBe('hello ' + token)
    expect(signal.aborted).toBe(false)
    emit({ type: 'thinking' })
    emit({ type: 'reasoning', text: 'private' })
    emit(tool)
    emit({ type: 'result', id: tool.id, name: tool.name, result: apiKey })
    emit({ type: 'system', text: 'condensing ' + apiKey })
    emit({ type: 'text', text: '<thi' })
    emit({ type: 'text', text: 'nk>secret</think>ok' })
    return result
  })
  await f.run()
  expect(f.lines().map((e) => e.type)).toEqual(['start', 'text', 'done'])
  expect(f.lines().at(-1)).toEqual(done)
  expect(f.begin).toHaveBeenCalledWith(
    session,
    'hello [redacted]',
    expect.objectContaining({ turnId: expect.any(String) }),
  )
  expect(JSON.stringify(f.lines())).not.toContain('secret')
  expect(f.event).not.toHaveBeenCalled()
  expect(f.finish).toHaveBeenCalledWith(done, 'ok')
})
test('protects short credential tokens and filters incomplete or nested reasoning from the transcript', async () => {
  const output =
    'before<think>outer<thinking>inner</think>hidden</thinking></think> key keyring<analysis>hidden'
  const f = fixture(
    async (_, __, emit) => {
      emit({ type: 'text', text: output })
      return { ...result, output }
    },
    { apiKey: 'key' },
  )
  await f.run()
  expect(f.finish).toHaveBeenCalledWith(
    { type: 'done', output: 'before [redacted] keyring' },
    'before [redacted] keyring',
  )
})
test('passes failure codes through and never forwards exception bodies', async () => {
  const error = { type: 'error' as const, code: 'PROVIDER_AUTH', text: 'Check the key.' }
  const a = fixture(async () => error)
  await a.run()
  expect(a.lines().slice(1)).toEqual([error])
  expect(a.finish).toHaveBeenCalledWith(error, undefined)
  const b = fixture(async () => {
    throw Error('secret')
  })
  await b.run()
  expect(b.lines().slice(1)).toEqual([{ type: 'error', code: 'RUN_FAILED' }])
  const c = fixture(async () => ({ ...result, output: '<think>only' }))
  await c.run()
  expect(c.lines().at(-1).code).toBe('EMPTY_RESPONSE')
})
test('failed history start never dispatches the message', async () => {
  const send = vi.fn(async () => result)
  const f = fixture(send)
  f.begin.mockImplementationOnce(() => {
    throw Error()
  })
  await f.run()
  expect(f.lines()).toEqual([{ error: 'HISTORY_UNAVAILABLE' }])
  expect(send).not.toHaveBeenCalled()
  expect(f.bridge.busySession(session)).toBe(false)
})
test('a failed final write cannot appear as a success', async () => {
  const f = fixture(async () => result)
  f.finish.mockImplementationOnce(() => {
    throw Error()
  })
  await f.run()
  expect(f.lines().at(-1)).toEqual({ type: 'error', code: 'HISTORY_UNAVAILABLE' })
})
test('a lost connection detaches only its reader and the sender finishes', async () => {
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const f = fixture(async (_, __, emit, signal) => {
    await waiting
    expect(signal.aborted).toBe(false)
    emit({ type: 'text', text: 'late' })
    return result
  })
  const pending = f.run()
  expect(f.bridge.busySession(session)).toBe(true)
  f.res.destroyed = true
  f.res.emit('close')
  release()
  await f.bridge.drained()
  await pending
  expect(f.finish).toHaveBeenCalledWith(done, 'ok')
  expect(f.lines().slice(1)).toEqual([])
  expect(f.res.end).not.toHaveBeenCalled()
  expect(f.bridge.busySession(session)).toBe(false)
})
test('reattaches just the current pending decision, not another copy after a vote', async () => {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const f = fixture(async (_, __, emit) => {
    emit({ type: 'text', text: apiKey.slice(0, 5) })
    emit({ type: 'text', text: apiKey.slice(5) })
    emit(tool)
    emit({ ...tool, type: 'approval' })
    await wait
    return result
  })
  const pending = f.run()
  const second = connection()
  f.bridge.attach(session, second.res as unknown as ServerResponse)
  expect(second.lines().map((e) => e.type)).toEqual(['start', 'approval'])
  f.bridge.decided(session)
  f.bridge.decided(randomUUID())
  const third = connection()
  f.bridge.attach(session, third.res as unknown as ServerResponse)
  expect(third.lines().map((e) => e.type)).toEqual(['start'])
  release()
  await pending
  expect(second.lines().at(-1)).toEqual(done)
})

test('another connection follows a running turn from its beginning and ends with it', async () => {
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const f = fixture(async (_, __, emit) => {
    emit({ type: 'text', text: 'first' })
    await waiting
    emit(tool)
    emit({ type: 'result', id: tool.id, name: tool.name, result: 'ok' })
    return result
  })
  const pending = f.run()
  await vi.waitFor(() => expect(f.lines()).toHaveLength(2))
  const next = connection()
  expect(f.bridge.attach(session, next.res as unknown as ServerResponse)).toBe(true)
  expect(f.bridge.active(session)).toMatchObject({
    messageId: expect.any(String),
    createdAt: expect.any(Number),
  })
  release()
  await f.bridge.drained()
  await pending
  expect(next.lines().map((e) => e.type)).toEqual(['start', 'text', 'reset', 'done'])
  expect(f.lines()).toEqual(next.lines())
  expect(f.bridge.attach(session, connection().res as unknown as ServerResponse)).toBe(false)
  expect(f.bridge.active(session)).toBeUndefined()
})
test('an explicit stop aborts the sender and records the stop', async () => {
  const f = fixture(async (_, __, emit, signal) => {
    emit({ type: 'text', text: 'partial' })
    return new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve(result))
    })
  })
  const pending = f.run()
  await vi.waitFor(() => expect(f.lines()).toHaveLength(2))
  expect(f.bridge.stop(session)).toBe(true)
  await pending
  expect(f.bridge.stop(session)).toBe(false)
  expect(f.finish).toHaveBeenCalledWith({ type: 'error', code: 'STOP' }, undefined)
  expect(f.lines().at(-1)).toEqual({ type: 'error', code: 'STOP' })
  expect(f.bridge.busy()).toBe(false)
})
test('eviction aborts every running turn as disconnected', async () => {
  const f = fixture(async (_, __, emit, signal) => {
    emit({ type: 'thinking' })
    return new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve(result))
    })
  })
  const pending = f.run()
  expect(f.lines()).toHaveLength(1)
  expect(f.bridge.busy()).toBe(true)
  f.bridge.abortAll()
  await pending
  expect(f.finish).toHaveBeenCalledWith({ type: 'error', code: 'DISCONNECTED' }, undefined)
})
test('a follower that disconnects stops receiving events while the turn continues', async () => {
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const f = fixture(async (_, __, emit) => {
    emit({ type: 'text', text: 'first' })
    await waiting
    emit({ type: 'text', text: 'second' })
    return result
  })
  const next = connection()
  const pending = f.run()
  await vi.waitFor(() => expect(f.lines()).toHaveLength(2))
  expect(f.bridge.attach(session, next.res as unknown as ServerResponse)).toBe(true)
  next.res.emit('close')
  release()
  await pending
  expect(next.lines().slice(1)).toEqual([{ type: 'text', text: 'first' }])
  expect(next.res.end).not.toHaveBeenCalled()
  expect(f.lines().map((e: { type: string }) => e.type)).toEqual(['start', 'text', 'text', 'done'])
})

test('a destroyed listener receives no terminal event', async () => {
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const f = fixture(async (_, __, emit) => {
    emit({ type: 'text', text: 'partial' })
    await waiting
    return result
  })
  const next = connection()
  const pending = f.run()
  await vi.waitFor(() => expect(f.lines()).toHaveLength(2))
  expect(f.bridge.attach(session, next.res as unknown as ServerResponse)).toBe(true)
  next.res.destroyed = true
  release()
  await pending
  expect(next.res.end).not.toHaveBeenCalled()
})
test('silence, a review and a large output last as long as the sender allows', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const f = fixture(async (_, __, emit) => {
    emit({ ...tool, type: 'approval' })
    await new Promise((resolve) => setTimeout(resolve, 600 * 60_000))
    emit({ type: 'thinking' })
    await new Promise((resolve) => setTimeout(resolve, 300 * 60_000))
    for (let i = 0; i < 3; i++) emit({ type: 'reasoning', text: 'x'.repeat(2 ** 20) })
    return result
  })
  const pending = f.run()
  await vi.advanceTimersByTimeAsync(998 * 60_000)
  await pending
  expect(f.lines().at(-1)).toEqual(done)
  expect(vi.getTimerCount()).toBe(0)
})

test('reattachment cannot start a new job when the original archive is unavailable', async () => {
  const send = vi.fn()
  const { bridge } = fixture(send, {
    history: {
      begin: () => {
        throw Error()
      },
    },
  })
  await expect(
    bridge.run(session, '', {
      turnId: randomUUID(),
      messageId: randomUUID(),
      userId: randomUUID(),
      createdAt: 10,
    }),
  ).rejects.toThrow('HISTORY_UNAVAILABLE')
  expect(send).not.toHaveBeenCalled()
})

test('forwards validated image parts to the transcript and sender', async () => {
  const image = {
    type: 'x-image' as const,
    id: '11111111-1111-4111-8111-111111111111',
    key: 'a'.repeat(43),
    iv: 'b'.repeat(16),
    mime: 'image/png' as const,
    width: 10,
    height: 20,
  }
  const send = vi.fn<Sender>(async () => result)
  const f = fixture(send)
  const { res } = connection()
  await f.bridge.run(session, '[图片]', res as unknown as ServerResponse, undefined, [image])
  expect(f.begin).toHaveBeenCalledWith(session, '[图片]', expect.any(Object), [image])
  expect(send.mock.calls[0]![5]).toEqual([image])
})
