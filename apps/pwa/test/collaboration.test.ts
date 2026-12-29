import { afterEach, expect, it, vi } from 'vitest'
import { collaborate, type Discussion, type Timeline } from '../src/collaboration'

const a = 'default',
  b = crypto.randomUUID()
const input: Discussion = {
  id: crypto.randomUUID(),
  topic: '选择方案',
  members: [
    { id: a, role: '' },
    { id: b, role: '评审' },
  ],
  budget: 4,
}
const start = { type: 'start', id: input.id, budget: 4 }
const one = { type: 'working', stage: 'proposal', agent: a }
const two = { ...one, agent: b }
const opinion = { ...one, type: 'post', text: '提案' }
const pass = { ...two, type: 'pass' }
const review = { type: 'working', stage: 'review', agent: b, target: a }
const reviewed = { ...review, type: 'post', text: '很好' }
const summary = { type: 'working', stage: 'summary', agent: a }
const result = { ...summary, type: 'post', text: '总结' }
const done = { type: 'done', calls: 4, used: 50 }
const proposals = [start, one, two, pass, opinion]
const another = { ...two, type: 'post', text: '备选' }
const both = [start, one, two, another, opinion]
const frames = (events: unknown[]) => events.map((event) => JSON.stringify(event)).join('\r\n')
const stream = (body: BodyInit | null) =>
  new Response(body, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8' } })
const request = vi.fn<typeof fetch>()
const token = crypto.randomUUID()
function receive(response: Response) {
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('localStorage', { getItem: () => token })
  request.mockResolvedValueOnce(response)
}
async function run(body = input, signal = new AbortController().signal) {
  const states: Timeline[] = []
  await collaborate(body, (t) => states.push(t), signal)
  return states
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  request.mockReset()
})
it('posts only the public topic and roles and joins split UTF-8 responses in stable working order', async () => {
  const data = new TextEncoder().encode(
    '\r\n' + frames([...both, review, reviewed, summary, result, done]),
  )
  receive(
    stream(
      new ReadableStream({
        start(c) {
          for (const byte of data) c.enqueue(Uint8Array.of(byte))
          c.close()
        },
      }),
    ),
  )
  const privateInput = {
    ...input,
    history: ['private'],
    members: input.members.map((m) => ({ ...m, persona: 'private', memory: 'private' })),
  }
  const states = await run(privateInput)
  expect(request).toHaveBeenCalledExactlyOnceWith(
    '/local/v1/collaborate',
    expect.objectContaining({
      method: 'POST',
      mode: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    }),
  )
  expect(JSON.parse(String(request.mock.calls[0]![1]!.body))).toEqual(input)
  expect(states[1]!.messages).toEqual([one, two])
  expect(states.at(-1)).toEqual({ messages: [opinion, another, reviewed, result], result: done })
})

it('matches concurrent reviews and accepts a summary that passes', async () => {
  const plan = { ...input, budget: 5 }
  const opposite = { ...review, agent: a, target: b }
  const skipped = { ...summary, type: 'pass' }
  const terminal = { ...done, calls: 5 }
  receive(
    stream(
      frames([
        { ...start, budget: 5 },
        ...both.slice(1),
        review,
        opposite,
        { ...opposite, type: 'pass' },
        reviewed,
        summary,
        skipped,
        terminal,
      ]),
    ),
  )
  expect((await run(plan)).at(-1)).toEqual({
    messages: [opinion, another, reviewed, { ...opposite, type: 'pass' }, skipped],
    result: terminal,
  })
})
it('accepts early completion when everyone passes and stops reading at the first terminal event', async () => {
  const early = { ...done, calls: 2 }
  receive(
    stream(
      frames([
        start,
        one,
        two,
        pass,
        { ...one, type: 'pass' },
        early,
        { type: 'error', code: 'FAILED' },
      ]),
    ),
  )
  expect((await run()).at(-1)?.result).toEqual(early)
})

it.each(['FAILED', 'TIMEOUT', 'REVOKED'])('allows a terminal %s after start', async (code) => {
  receive(stream(frames([start, { type: 'error', code, raw: token }])))
  expect((await run()).at(-1)?.result).toEqual({ type: 'error', code })
})

it.each([
  { members: [input.members[0]!] },
  { members: [input.members[0]!, input.members[0]!] },
  { topic: ' ' },
  { topic: 'a'.repeat(3001) },
  { budget: 2 },
  { budget: 6 },
  { budget: 3.5 },
  { members: [input.members[0]!, { id: b, role: 'a'.repeat(241) }] },
])('rejects invalid room %# before any transmission', async (patch) => {
  receive(stream(''))
  expect((await run({ ...input, ...patch })).at(-1)?.result).toEqual({
    type: 'error',
    code: 'INVALID',
  })
  expect(request).not.toHaveBeenCalled()
})

it.each([
  [start, summary],
  [start, one, two, summary],
  [...proposals, review],
  [...both, { ...done, calls: 2 }],
  [...both, review, summary],
  [...both, summary, result, review],
  [start, start],
  [{ ...start, id: b }],
  [{ ...start, budget: 3 }],
  [one],
  [start, { ...one, agent: crypto.randomUUID() }],
  [start, { ...one, target: b }],
  [start, { ...review, target: b }],
  [...proposals, { ...review, target: crypto.randomUUID() }],
  [...proposals, { ...summary, agent: b }],
  [start, one, one],
  [start, opinion],
  [start, one, { ...opinion, text: '' }],
  [start, one, { ...one, text: 'extra' }],
  [start, one, opinion, opinion],
  [start, one, { ...done, calls: 1 }],
  [...proposals, done],
  [start, { type: 'error', code: token }],
  [start, { type: 'unknown' }],
  [...proposals, review, reviewed, summary, result, { ...review, agent: a, target: b }],
])('rejects invalid events at the protocol boundary %#', async (...events) => {
  receive(stream(frames(events)))
  expect((await run()).at(-1)?.result).toEqual({ type: 'error', code: 'INVALID' })
})

it.each([new Response('HTML'), stream('{'), stream(null), stream(new Uint8Array([255]))])(
  'rejects bad response %#',
  async (res) => {
    receive(res)
    expect((await run()).at(-1)?.result).toEqual({ type: 'error', code: 'INVALID' })
  },
)
it('reports premature EOF while preserving completed posts', async () => {
  receive(stream(frames(proposals)))
  expect((await run()).at(-1)).toEqual({
    messages: [opinion, pass],
    result: { type: 'error', code: 'INCOMPLETE' },
  })
})
it('asks the owner to reconfigure when a link has expired', async () => {
  receive(Response.json({ error: 'MODEL_REQUIRED' }, { status: 409 }))
  expect((await run()).at(-1)?.result).toEqual({ type: 'error', code: 'REVOKED' })
})
it.each([
  [429, 'BUSY'],
  [409, 'BUSY'],
  [403, 'REVOKED'],
  [503, 'FAILED'],
] as const)('sanitizes HTTP %s', async (status, code) => {
  receive(new Response(token, { status }))
  expect((await run()).at(-1)?.result).toEqual({ type: 'error', code })
})
it('does not reflect transport errors', async () => {
  vi.stubGlobal('fetch', request)
  vi.stubGlobal('localStorage', { getItem: () => token })
  request.mockRejectedValueOnce(Error(token))
  expect((await run()).at(-1)?.result).toEqual({ type: 'error', code: 'NETWORK' })
})
it('aborts a stalled stream when the client timeout expires', async () => {
  const timeout = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timeout.signal)
  const cancel = vi.fn()
  const source = new ReadableStream({ cancel })
  receive(stream(source))
  const work = run()
  await vi.waitFor(() => expect(source.locked).toBe(true))
  timeout.abort()
  expect((await work).at(-1)?.result).toEqual({ type: 'error', code: 'TIMEOUT' })
  expect(cancel).toHaveBeenCalled()
})
it('stops subsequent events in the same chunk after cancellation', async () => {
  receive(stream(frames(proposals)))
  const abort = new AbortController()
  const seen: Timeline[] = []
  await collaborate(
    input,
    (t) => {
      seen.push(t)
      abort.abort()
    },
    abort.signal,
  )
  expect(seen.at(-1)).toEqual({ messages: [one], result: { type: 'error', code: 'STOP' } })
})
