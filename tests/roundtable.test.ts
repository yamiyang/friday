import { randomUUID } from 'node:crypto'
import { expect, test, vi } from 'vitest'
import { roundtable, type Meeting, type MeetingEvent } from '../apps/bridge/src/roundtable'

const provider = { baseURL: 'https://fixture.invalid/v1', model: 'synthetic', apiKey: randomUUID() }
const people = [
  { id: randomUUID(), name: 'Rose', role: 'Project coordinator' },
  { id: randomUUID(), name: 'Sky', role: 'Risk reviewer' },
  { id: randomUUID(), name: 'Sage', role: 'Product researcher' },
  { id: randomUUID(), name: 'Iris', role: 'Privacy engineer' },
  { id: randomUUID(), name: 'Lee', role: 'Design lead' },
]
function meeting(n = 3, budget = 2 * n + 1): Meeting {
  return {
    id: randomUUID(),
    topic: 'How should we test this project?',
    members: people.slice(0, n),
    budget,
  }
}
const signal = () => new AbortController().signal
const secret = 'private-reasoning-' + randomUUID()
const answer = (content: string, completion_tokens = 5) =>
  Response.json({
    choices: [{ finish_reason: 'stop', message: { content, reasoning_content: secret } }],
    usage: { prompt_tokens: 40, completion_tokens },
  })
const scripted = (...answers: string[]) =>
  vi.fn<typeof fetch>().mockImplementation(async () => answer(answers.shift()!))
async function collect(input: Meeting, transport: typeof fetch) {
  const events: MeetingEvent[] = []
  await roundtable(input, provider, transport, signal(), (e) => events.push(e))
  return events
}

test('independent concurrent proposals and blind peer reviews precede a dissent-aware synthesis', async () => {
  const room = meeting(3)
  const [rose, sky, sage] = people.map((p) => p.id)
  const proposals = ['Start with a pilot.', 'Hold off pending testing.', 'Publish error rates.']
  const reviews = ['Test on mobile too.', 'Count active sessions.', 'I disagree with the pilot.']
  const conclusion = 'Run a test first. Revisit the pilot afterwards.'
  const events: MeetingEvent[] = []
  const resolvers: ((reply: Response) => void)[] = []
  const transport = vi
    .fn<typeof fetch>()
    .mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)))
  const job = roundtable(room, provider, transport, signal(), (ev) => events.push(ev))
  await vi.waitFor(() => expect(resolvers).toHaveLength(3))
  expect(events).toEqual(
    [rose, sky, sage].map((agent) => ({ type: 'working', stage: 'proposal', agent })),
  )
  resolvers[1]!(answer(proposals[1]!))
  await vi.waitFor(() =>
    expect(events[3]).toEqual({ type: 'post', stage: 'proposal', agent: sky, text: proposals[1] }),
  )
  expect(resolvers).toHaveLength(3)
  resolvers[0]!(answer(proposals[0]!))
  resolvers[2]!(answer(proposals[2]!))
  await vi.waitFor(() => expect(resolvers).toHaveLength(6))
  expect(events.slice(-3)).toEqual([
    { type: 'working', stage: 'review', agent: rose, target: sky },
    { type: 'working', stage: 'review', agent: sky, target: sage },
    { type: 'working', stage: 'review', agent: sage, target: rose },
  ])
  const messages = (i: number) => JSON.parse(String(transport.mock.calls[i]![1]!.body)).messages
  const input = (i: number) => JSON.parse(messages(i)[1].content)
  for (let i = 0; i < 3; i++) {
    expect(input(i)).toEqual({ stage: 'proposal', topic: room.topic, posts: [] })
    const other = (i + 1) % 3
    expect(input(i + 3)).toEqual({
      stage: 'review',
      topic: room.topic,
      posts: [{ agent: people[other]!.name, stage: 'proposal', text: proposals[other] }],
    })
    expect(messages(i)[0].content).toContain(people[i]!.role)
    expect(messages(i + 3)[0].content).toContain(people[i]!.role)
    for (const peer of room.members.filter((p) => p !== people[i])) {
      expect(messages(i)[0].content).not.toContain(peer.role)
      expect(messages(i + 3)[0].content).not.toContain(peer.role)
    }
    resolvers[3 + i]!(answer(reviews[i]!))
  }
  await vi.waitFor(() => expect(resolvers).toHaveLength(7))
  expect(events.at(-1)).toEqual({ type: 'working', stage: 'summary', agent: rose })
  expect(messages(6)[0].content).toContain(people[0]!.role)
  expect(messages(6)[0].content).toMatch(/disagree|dissent/i)
  expect(messages(6)[0].content).toMatch(/next action/i)
  expect(input(6)).toEqual({
    stage: 'summary',
    topic: room.topic,
    posts: [
      ...proposals.map((text, i) => ({ stage: 'proposal', agent: people[i]!.name, text })),
      ...reviews.map((text, i) => ({
        stage: 'review',
        agent: people[i]!.name,
        target: people[(i + 1) % 3]!.name,
        text,
      })),
    ],
  })
  resolvers[6]!(answer(conclusion, 7))
  await job
  expect(events.slice(-2)).toEqual([
    { type: 'post', stage: 'summary', agent: rose, text: conclusion },
    { type: 'done', calls: 7, used: 37 },
  ])
  for (const [url, init] of transport.mock.calls) {
    expect(url).toBe(provider.baseURL + '/chat/completions')
    expect(new Headers(init!.headers).get('authorization')).toBe('Bearer ' + provider.apiKey)
    expect(init!.redirect).toBe('error')
    const request = JSON.parse(String(init!.body))
    expect(request).toMatchObject({
      stream: false,
      model: provider.model,
      max_completion_tokens: 1024,
    })
    expect(request.tools).toBeUndefined()
    expect(request.messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user'])
    expect(String(init!.body)).not.toContain(secret)
    expect(String(init!.body)).not.toContain(room.id)
    expect(String(init!.body)).not.toContain(provider.apiKey)
    for (const member of room.members) expect(String(init!.body)).not.toContain(member.id)
  }
  expect(JSON.stringify(events)).not.toContain(secret)
  expect(JSON.stringify(events)).not.toContain(provider.apiKey)
})

test.each([3, 4, 5])(
  'a two-member room reserves the last of %d calls for the first member',
  async (budget) => {
    const replies = Array.from({ length: budget }, (_, i) => 'reply ' + i)
    const events = await collect(meeting(2, budget), scripted(...replies))
    expect(
      events.filter((event) => event.type === 'working' && event.stage === 'review'),
    ).toHaveLength(budget - 3)
    expect(events.at(-2)).toMatchObject({
      type: 'post',
      stage: 'summary',
      agent: people[0]!.id,
      text: replies.at(-1),
    })
    expect(events.at(-1)).toEqual({ type: 'done', calls: budget, used: budget * 5 })
  },
)

test('PASS and whitespace suppress broadcasts and can finish the meeting without a synthesis', async () => {
  const transport = scripted('[PASS]', '  \n', '\n [PASS] ')
  const events = await collect(meeting(), transport)
  expect(transport).toHaveBeenCalledTimes(3)
  expect(events.filter((event) => event.type === 'pass')).toHaveLength(3)
  expect(events.at(-1)).toEqual({ type: 'done', calls: 3, used: 15 })
  expect(events.some((event) => event.type === 'post')).toBe(false)
})

test('one substantive proposal needs no self-review and the chair can summarize after passing', async () => {
  const transport = scripted(
    '[PASS]',
    'Try a pilot.',
    'Try   a pilot.',
    'Next, select participants.',
  )
  const events = await collect(meeting(), transport)
  expect(events.some((event) => event.type !== 'done' && event.stage === 'review')).toBe(false)
  expect(events.filter((event) => event.type === 'post')).toHaveLength(2)
  expect(events.at(-2)).toMatchObject({ stage: 'summary', agent: people[0]!.id })
  expect(events.at(-1)).toEqual({ type: 'done', calls: 4, used: 20 })
})

test('review assignments skip silent members and exact duplicate opinions stay off the record', async () => {
  const events = await collect(
    meeting(),
    scripted('First', '[PASS]', 'Third', '[PASS]', 'First', '[PASS]'),
  )
  expect(events.filter((event) => event.type === 'pass' && event.stage === 'review')).toEqual([
    { type: 'pass', stage: 'review', agent: people[0]!.id, target: people[2]!.id },
    { type: 'pass', stage: 'review', agent: people[2]!.id, target: people[0]!.id },
  ])
  expect(events.at(-2)).toMatchObject({ type: 'pass', stage: 'summary' })
  expect(events.at(-1)).toEqual({ type: 'done', calls: 6, used: 30 })
})

test('a literal [PASS] prefix with substantive text is a post and room prompts exclude private fields', async () => {
  const publicText = '[PASS] is a marker, not a vote.'
  const extra = randomUUID()
  const room = meeting(2, 3)
  Object.assign(room.members[0]!, {
    memory: extra,
    gender: extra,
    persona: extra,
    skills: [extra],
    mcp: [extra],
  })
  const transport = scripted(publicText, 'second', 'summary')
  const events = await collect(room, transport)
  expect(events.some((e) => e.type === 'post' && e.text === publicText)).toBe(true)
  expect(JSON.stringify(transport.mock.calls)).not.toContain(extra)
})

test('the largest room fits the SDK context even with long escaped data and non-BMP text', async () => {
  const room = meeting(5)
  room.topic = '界'.repeat(3000)
  const replies = Array.from({ length: 11 }, (_, i) => String(i) + '🌱"\\\n'.repeat(1200))
  const transport = scripted(...replies)
  const events = await collect(room, transport)
  const posts = events.filter((e) => e.type === 'post')
  expect(posts).toHaveLength(11)
  for (const post of posts) {
    expect(post.text.length).toBeLessThanOrEqual(3500)
    expect(post.text).not.toMatch(/[\uD800-\uDFFF]/u)
    expect(post.text.endsWith('…')).toBe(true)
  }
  expect(events.at(-1)).toEqual({ type: 'done', calls: 11, used: 55 })
})

test('over-budget and malformed provider outputs never become public contributions or retries', async () => {
  for (const bad of [
    answer('too many tokens', 1025),
    new Response('sensitive', { status: 429 }),
    new Response('not JSON'),
    answer('x'.repeat(2 * 1024 * 1024)),
  ]) {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(bad)
      .mockResolvedValueOnce(answer('fine'))
    const events: MeetingEvent[] = []
    await expect(
      roundtable(meeting(2), provider, transport, signal(), (e) => events.push(e)),
    ).rejects.toThrow()
    expect(transport).toHaveBeenCalledTimes(2)
    expect(events.some((e) => e.type === 'done')).toBe(false)
    expect(JSON.stringify(events)).not.toContain('sensitive')
    expect(JSON.stringify(events)).not.toContain('too many tokens')
  }
})

test('any provider failure cancels concurrent peers, without exposing provider errors', async () => {
  let fail!: (reason: Error) => void
  const stopped = vi.fn()
  const transport = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject
        }),
    )
    .mockImplementation(
      (_url, init) =>
        new Promise((_, reject) =>
          init!.signal!.addEventListener('abort', () => {
            stopped()
            reject(Error('cancelled'))
          }),
        ),
    )
  const emit = vi.fn()
  const run = roundtable(meeting(), provider, transport, signal(), emit)
  await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(3))
  fail(Error('provider credentials ' + secret))
  await expect(run).rejects.toThrow('ROUND_FAILED')
  expect(stopped).toHaveBeenCalledTimes(2)
  expect(emit).toHaveBeenCalledTimes(3)
})

test('a client cancellation prevents later posts or a summary, even during a review', async () => {
  const controller = new AbortController()
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(answer('One'))
    .mockResolvedValueOnce(answer('Two'))
    .mockImplementation(
      (_url, init) =>
        new Promise((_, reject) =>
          init!.signal!.addEventListener('abort', () => reject(Error('aborted'))),
        ),
    )
  const events: MeetingEvent[] = []
  const run = roundtable(meeting(2), provider, transport, controller.signal, (e) => events.push(e))
  await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(4))
  controller.abort()
  await expect(run).rejects.toMatchObject({ name: 'AbortError' })
  expect(events.slice(-2).every((e) => e.type === 'working' && e.stage === 'review')).toBe(true)
  const emit = vi.fn()
  await expect(
    roundtable(meeting(2), provider, transport, controller.signal, emit),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(emit).not.toHaveBeenCalled()
})

test('invalid call budgets cannot trigger a provider request', async () => {
  const transport = vi.fn<typeof fetch>()
  for (const budget of [2, 4.5, 6])
    await expect(
      roundtable(meeting(2, budget), provider, transport, signal(), vi.fn()),
    ).rejects.toThrow('INVALID_MEETING')
  expect(transport).not.toHaveBeenCalled()
})

test('provider inline thinking markup never reaches the public record or a later prompt', async () => {
  const transport = scripted(
    '<think>' + secret + '</think>\nProposal',
    '<reasoning>' + secret,
    'Summary',
  )
  const events = await collect(meeting(2, 3), transport)
  expect(events.filter((e) => e.type === 'post').map((e) => e.text)).toEqual([
    'Proposal',
    'Summary',
  ])
  expect(events.filter((e) => e.type === 'pass')).toHaveLength(1)
  expect(JSON.stringify(transport.mock.calls)).not.toContain(secret)
  expect(JSON.stringify(events)).not.toContain(secret)
})

test('a provider echoing the authorization credential cannot publish it or trigger another phase', async () => {
  const transport = scripted('Authorization: Bearer ' + provider.apiKey, 'Second', 'Summary')
  const events: MeetingEvent[] = []
  await expect(
    roundtable(meeting(2), provider, transport, signal(), (ev) => events.push(ev)),
  ).rejects.toThrow('ROUND_FAILED')
  expect(transport).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(events)).not.toContain(provider.apiKey)
})

test('embedded credentials stay out of events even when inline tags divide the key', async () => {
  const key = provider.apiKey
  for (const echo of [key, key.slice(0, 8) + '<think>hidden</think>' + key.slice(8)]) {
    const transport = scripted('Do not share ' + echo + ' publicly.', 'Another post', 'Summary')
    const events: MeetingEvent[] = []
    await expect(
      roundtable(meeting(2, 3), provider, transport, signal(), (ev) => events.push(ev)),
    ).rejects.toThrow('ROUND_FAILED')
    expect(transport).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(events)).not.toContain(key)
  }
})

test('a one-letter local provider placeholder does not block ordinary sentences', async () => {
  const transport = scripted('Example text.', 'Next step.', 'Explore both.')
  const emit = vi.fn()
  await roundtable(meeting(2, 3), { ...provider, apiKey: 'x' }, transport, signal(), emit)
  expect(emit).toHaveBeenLastCalledWith({ type: 'done', calls: 3, used: 15 })
})
