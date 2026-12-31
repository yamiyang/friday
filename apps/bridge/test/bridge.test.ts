import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { expect, onTestFinished, test, vi } from 'vitest'
import { createBridge, type Sender } from '../src/index'
const session = randomUUID(),
  token = randomUUID(),
  apiKey = randomUUID()
const done = { type: 'done' as const, used: 4, steps: 1 }
const result = { ...done, output: 'ok' }
const tool = { type: 'tool' as const, name: 'arbitrary', args: { value: apiKey }, id: randomUUID() }
function fixture(send: Sender, options = {}) {
  const event = vi.fn(),
    finish = vi.fn(),
    begin = vi.fn(() => ({ event, finish }))
  const chunks: string[] = []
  const res = Object.assign(new EventEmitter(), {
    writeHead: vi.fn(),
    destroyed: false,
    write: (v: string) => chunks.push(v),
    end: vi.fn((v: string) => chunks.push(v)),
  })
  const bridge = createBridge({ send, history: { begin }, apiKey, token, ...options })
  const run = () => bridge.run(session, 'hello ' + token, res as unknown as ServerResponse)
  const lines = () => chunks.map((v) => JSON.parse(v))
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
  expect(f.lines()).toContainEqual(tool)
  expect(f.lines().at(-1)).toEqual(done)
  expect(f.begin).toHaveBeenCalledWith(session, 'hello [redacted]')
  expect(f.event.mock.calls.map(([e]) => e)).toEqual([
    { ...tool, args: { value: '[redacted]' } },
    { type: 'result', id: tool.id, name: tool.name, result: '[redacted]' },
    { type: 'system', text: 'condensing [redacted]' },
    { type: 'text', text: 'ok' },
  ])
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
  expect(f.finish).toHaveBeenCalledWith(done, 'before [redacted] keyring')
})
test('passes failure codes through and never forwards exception bodies', async () => {
  const error = { type: 'error' as const, code: 'PROVIDER_AUTH', text: 'Check the key.' }
  const a = fixture(async () => error)
  await a.run()
  expect(a.lines()).toEqual([error])
  expect(a.finish).toHaveBeenCalledWith(error, undefined)
  const b = fixture(async () => {
    throw Error('secret')
  })
  await b.run()
  expect(b.lines()).toEqual([{ type: 'error', code: 'RUN_FAILED' }])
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
test.each(['chunk', 'flush', 'finish'])('a %s failure cannot appear as a success', async (key) => {
  const f = fixture(async (_, __, emit) => {
    emit(key === 'chunk' ? tool : { type: 'text', text: 'ok' })
    return result
  })
  const method = key === 'finish' ? f.finish : f.event
  method.mockImplementationOnce(() => {
    throw Error()
  })
  await f.run()
  expect(f.lines().at(-1)).toEqual({ type: 'error', code: 'HISTORY_UNAVAILABLE' })
})
test('a lost connection cancels the sender and sends nothing more', async () => {
  const f = fixture(async (_, __, emit, signal) => {
    await new Promise((resolve) => signal.addEventListener('abort', resolve))
    emit({ type: 'text', text: 'late' })
    return result
  })
  const pending = f.run()
  expect(f.bridge.busySession(session)).toBe(true)
  f.res.destroyed = true
  f.res.emit('close')
  await f.bridge.drained()
  await pending
  expect(f.finish).toHaveBeenCalledWith({ type: 'error', code: 'DISCONNECTED' }, undefined)
  expect(f.res.end).not.toHaveBeenCalled()
  expect(f.bridge.busySession(session)).toBe(false)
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
