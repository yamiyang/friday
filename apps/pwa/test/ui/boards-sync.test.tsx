import { afterEach, expect, test, vi } from 'vitest'
import { createBeingBoards } from '../../src/cards/host/being-boards'

type Stream = { controller: ReadableStreamDefaultController<Uint8Array>; signal: AbortSignal }
const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubBoards() {
  const streams: Stream[] = []
  const responses: unknown[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== '/local/v1/boards') throw new Error('unexpected ' + String(input))
    if (init?.body) {
      const next = responses.shift()
      return Response.json(next ?? { boards: [] })
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streams.push({ controller, signal: init!.signal! })
        init!.signal!.addEventListener('abort', () => {
          try {
            controller.error(new Error('aborted'))
          } catch {
            // already closed
          }
        })
      },
    })
    return new Response(body)
  })
  vi.stubGlobal('fetch', fetchMock)
  return {
    streams,
    responses,
    opened: () => streams.length,
    push: (value: unknown) =>
      streams.at(-1)!.controller.enqueue(new TextEncoder().encode(JSON.stringify(value) + '\n')),
  }
}

const update = (text: string, session = '') => ({
  agent: 'default',
  session,
  board: { data: { status: text }, cards: [] },
})

test('one tab owns the boards stream and shares updates with other tabs', async () => {
  const net = stubBoards()
  const first = createBeingBoards()
  const second = createBeingBoards()
  cleanups.push(() => {
    first.stop()
    second.stop()
  })
  first.start()
  await vi.waitFor(() => expect(net.opened()).toBe(1))
  second.start()
  net.push(update('first'))
  await vi.waitFor(() => {
    expect(first.get('default').data).toEqual({ status: 'first' })
    expect(second.get('default').data).toEqual({ status: 'first' })
  })
  net.responses.push({ boards: [update('refreshed', 's1')] })
  await first.refresh('default', 's1')
  await vi.waitFor(() => expect(second.get('default', 's1').data).toEqual({ status: 'refreshed' }))

  const channel = new BroadcastChannel('friday-chat-boards-v1')
  cleanups.push(() => channel.close())
  channel.postMessage({ type: 'hello' })
  await new Promise((r) => setTimeout(r, 50))
  channel.postMessage({ type: 'snapshot', boards: {}, supplied: {} })
  await vi.waitFor(() => expect(second.get('default').data).toEqual({}))
  expect(first.get('default').data).toEqual({ status: 'first' })
  channel.postMessage({ type: 'update', update: update('manual') })
  await vi.waitFor(() => expect(second.get('default').data).toEqual({ status: 'manual' }))
  expect(first.get('default').data).toEqual({ status: 'manual' })

  // The leader tab closing hands the single stream to another tab.
  first.stop()
  await vi.waitFor(() => expect(net.opened()).toBe(2))
  net.push(update('second'))
  await vi.waitFor(() => expect(second.get('default').data).toEqual({ status: 'second' }))
})

test('a new tab receives the leader snapshot and fallback works without Web Locks', async () => {
  const net = stubBoards()
  const leader = createBeingBoards()
  cleanups.push(() => leader.stop())
  leader.start()
  await vi.waitFor(() => expect(net.opened()).toBe(1))
  net.push(update('snapshot'))
  await vi.waitFor(() => expect(leader.get('default').data).toEqual({ status: 'snapshot' }))
  const follower = createBeingBoards()
  cleanups.push(() => follower.stop())
  follower.start()
  await vi.waitFor(() => expect(follower.get('default').data).toEqual({ status: 'snapshot' }))
  expect(net.opened()).toBe(1)

  const descriptor = Object.getOwnPropertyDescriptor(Navigator.prototype, 'locks')
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
  cleanups.push(() => {
    if (descriptor) Object.defineProperty(Navigator.prototype, 'locks', descriptor)
    else delete (navigator as unknown as { locks?: unknown }).locks
  })
  const fallback = createBeingBoards()
  cleanups.push(() => fallback.stop())
  fallback.start()
  await vi.waitFor(() => expect(net.opened()).toBe(2))
  net.push(update('fallback'))
  await vi.waitFor(() => expect(fallback.get('default').data).toEqual({ status: 'fallback' }))
})
