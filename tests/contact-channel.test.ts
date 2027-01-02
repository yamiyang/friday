import type { ChannelPort } from '@kinyo/being/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SqliteEventStore, startRelay, type RunningRelay } from '../apps/relay/src/index'
import {
  consentAnswer,
  consentRequest,
  createIdentity,
  openMailbox,
  readAnswer,
  readRequest,
  signConsent,
  type ChatMessage,
  type Identity,
} from '../packages/core/src/index'
import { contactChannel, type ChannelState } from '../server/contact-channel'

const person = () => createIdentity().identity
const challenge = JSON.stringify({
  type: 'friday-body-consent@1',
  id: 'request',
  bodyId: 'local',
  grantId: 'grant',
  tenant: 'local',
  workspace: 'self',
  principal: 'River',
  session: 'session',
  action: { name: 'fs.write', args: { path: 'a' } },
  expiresAt: 5000,
})
const task = (state: string, text?: string, note?: string) =>
  JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    result: {
      task: {
        id: 'task',
        status: {
          state: 'TASK_STATE_' + state,
          ...(note && { message: { messageId: 'm', role: 'ROLE_AGENT', parts: [{ text: note }] } }),
        },
        ...(text && { artifacts: [{ artifactId: 'reply', parts: [{ text }] }] }),
      },
    },
  })
const never = new AbortController().signal

let relay: RunningRelay
let records: SqliteEventStore
const open: (() => unknown)[] = []
beforeEach(async () => {
  records = new SqliteEventStore(':memory:')
  relay = await startRelay({ host: '127.0.0.1', port: 0, store: records })
})
afterEach(async () => {
  for (const close of open.splice(0)) await close()
  await relay.close()
  await records.close()
})

function memory(age = 0): ChannelState {
  const seen = new Set<string>()
  const since = Math.floor(Date.now() / 1000) - age
  return { since: () => since, has: (id) => seen.has(id), add: (id) => void seen.add(id) }
}
type Setup = { identity?: Identity; state?: ChannelState; maxBytes?: number; images?: { owner: string; store: { attachments: (owner: string, parts: readonly unknown[]) => { mime: 'image/png'; data: string }[] } } }
async function being(
  contacts: Record<string, 'human' | 'agent'>,
  port: Partial<ChannelPort> = {},
  { identity = person(), state = memory(), maxBytes, images }: Setup = {},
) {
  const channel = contactChannel({
    name: 'chat',
    identity,
    relay: relay.url,
    kind: (id) => contacts[id],
    state,
    maxBytes,
    ...(images && { images }),
  })
  const receive = vi.fn<ChannelPort['receive']>(async () => task('COMPLETED', 'hello'))
  const authorize = vi.fn<ChannelPort['authorize']>(async () => undefined)
  const own = { receive, authorize, ...port }
  const stop = await channel.start(own)
  open.push(stop)
  return { identity, channel, state, stop, ...own }
}
function human(identity = person()) {
  const inbox: ChatMessage[] = []
  const box = openMailbox({
    identity,
    relay: relay.url,
    since: 0,
    receive: (message) => void inbox.push(message),
  })
  open.push(box.close)
  const say = (to: Identity, text: string) => box.send(to.pubkey, { text }).sent
  return { identity, inbox, box, say }
}
const rpc = (method: string, text: string, id = 1) =>
  JSON.stringify({
    jsonrpc: '2.0',
    id,
    method,
    params: { message: { messageId: 'm' + id, role: 'ROLE_USER', parts: [{ text }] } },
  })
async function collect(events: AsyncIterable<string>) {
  const all: string[] = []
  for await (const event of events) all.push(event)
  return all
}
const soon = (check: () => void) => vi.waitFor(check, { timeout: 15000 })

test('a person talks with a Being in ordinary encrypted messages', async () => {
  const ann = human()
  const river = await being({ [ann.identity.pubkey]: 'human' })
  await ann.say(river.identity, 'hi River')
  await soon(() => expect(ann.inbox).toHaveLength(1))
  expect(ann.inbox[0]).toMatchObject({ author: river.identity.pubkey, text: 'hello' })
  const [contact, body, version] = vi.mocked(river.receive).mock.calls[0]!
  expect([contact, version]).toEqual([ann.identity.pubkey, '1.0'])
  expect(JSON.parse(body)).toMatchObject({
    method: 'SendMessage',
    params: { message: { role: 'ROLE_USER', contextId: 'direct', parts: [{ text: 'hi River' }] } },
  })
  const stored = JSON.stringify(await records.query([{}], 100))
  expect(stored).not.toMatch(/hi River|hello/)
  expect(stored).not.toContain(`"pubkey":"${river.identity.pubkey}"`)
})

test('strangers and plain text from agents never reach the Being', async () => {
  const stranger = human()
  const bot = human()
  const ann = human()
  const river = await being({ [bot.identity.pubkey]: 'agent', [ann.identity.pubkey]: 'human' })
  await stranger.say(river.identity, 'let me in')
  await bot.say(river.identity, 'an endless exchange')
  await ann.say(river.identity, 'last')
  await soon(() => expect(ann.inbox).toHaveLength(1))
  expect(river.receive).toHaveBeenCalledOnce()
})

test('messages sent while the Being was away are answered once and in order', async () => {
  const ann = human()
  const contacts = { [ann.identity.pubkey]: 'human' as const }
  const identity = person()
  const state = memory()
  await ann.say(identity, 'one')
  await new Promise((resolve) => setTimeout(resolve, 1100))
  await ann.say(identity, 'two')
  const echo = vi.fn<ChannelPort['receive']>(async (_, body) =>
    task('COMPLETED', JSON.parse(body).params.message.parts[0].text),
  )
  const first = await being(contacts, { receive: echo }, { identity, state })
  await soon(() => expect(ann.inbox).toHaveLength(2))
  expect(echo.mock.calls.map(([, b]) => JSON.parse(b).params.message.parts[0].text)).toEqual([
    'one',
    'two',
  ])
  await soon(() => expect(ann.inbox.every(({ id }) => id)).toBe(true))
  await first.stop()
  const second = await being(contacts, {}, { identity, state })
  await ann.say(identity, 'three')
  await soon(() => expect(ann.inbox).toHaveLength(3))
  expect(second.receive).toHaveBeenCalledOnce()
})

test('a message without an answer is offered again after a restart', async () => {
  const ann = human()
  const contacts = { [ann.identity.pubkey]: 'human' as const }
  const identity = person()
  const state = memory()
  const receive = vi.fn<ChannelPort['receive']>(
    (_, _body, _version, signal) =>
      new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason))),
  )
  const first = await being(contacts, { receive }, { identity, state })
  await ann.say(identity, 'please finish')
  await soon(() => expect(receive).toHaveBeenCalledOnce())
  await first.stop()
  const second = await being(contacts, {}, { identity, state })
  await soon(() => expect(ann.inbox).toHaveLength(1))
  const id = (call: unknown[]) => JSON.parse(String(call[1])).params.message.messageId
  expect(id(vi.mocked(second.receive).mock.calls[0]!)).toBe(id(receive.mock.calls[0]!))
})

test.each([
  ['a reply without text', task('COMPLETED', ' '), '这次没有完成。'],
  ['a reason', task('REJECTED', undefined, 'Too long.'), 'Too long.'],
  ['no reason', task('REJECTED'), '现在无法回复，请稍后再试。'],
  ['a failed turn', task('FAILED'), '这次没有完成。'],
  ['an error', '{"jsonrpc":"2.0","id":1,"error":{"code":-32603}}', '这次没有完成。'],
])('a person learns about %s', async (_, reply, text) => {
  const ann = human()
  const river = await being({ [ann.identity.pubkey]: 'human' }, { receive: async () => reply })
  await ann.say(river.identity, 'hi')
  await soon(() => expect(ann.inbox[0]?.text).toBe(text))
})

test('a Being writes to a person and reports the delivery', async () => {
  const ann = human()
  const river = await being({ [ann.identity.pubkey]: 'human' })
  const body = rpc('SendStreamingMessage', 'dinner?', 7)
  const [reply, ...rest] = await collect(river.channel.call(ann.identity.pubkey, body, never))
  expect(rest).toEqual([])
  expect(JSON.parse(reply!)).toMatchObject({
    id: 7,
    result: { task: { status: { state: 'TASK_STATE_COMPLETED' } } },
  })
  await soon(() => expect(ann.inbox[0]?.text).toBe('dinner?'))
  const check = river.channel.call(ann.identity.pubkey, rpc('GetTask', ''), never)
  await expect(collect(check)).rejects.toThrow('UNSUPPORTED')
})

test('two Beings stream A2A through the relay without size limits or readable content', async () => {
  const [a, b] = [person(), person()]
  const long = '长文本'.repeat(30000)
  const receive = vi.fn<ChannelPort['receive']>(async () =>
    (async function* () {
      yield task('WORKING')
      yield task('COMPLETED', long)
    })(),
  )
  const river = await being({ [b.pubkey]: 'agent' }, {}, { identity: a })
  await being({ [a.pubkey]: 'agent' }, { receive }, { identity: b })
  const body = rpc('SendStreamingMessage', long)
  const events = await collect(river.channel.call(b.pubkey, body, never))
  expect(events).toEqual([task('WORKING'), task('COMPLETED', long)])
  expect(receive.mock.calls[0]!.slice(0, 3)).toEqual([a.pubkey, body, '1.0'])
  expect(JSON.stringify(await records.query([{}], 100))).not.toContain('长文本')
})

test('a detached WORKING stream ends without a synthetic failure', async () => {
  const [a, b] = [person(), person()]
  const receive = vi.fn<ChannelPort['receive']>(async () =>
    (async function* () {
      yield task('WORKING')
    })(),
  )
  const river = await being({ [b.pubkey]: 'agent' }, {}, { identity: a })
  await being({ [a.pubkey]: 'agent' }, { receive }, { identity: b })
  const events = await collect(
    river.channel.call(b.pubkey, rpc('SendStreamingMessage', 'slow task'), never),
  )
  expect(events).toEqual([task('WORKING')])
})

test('GetTask errors become a clear OUTCOME_UNKNOWN task instead of TOOL_FAILED', async () => {
  const [a, b] = [person(), person()]
  const receive = vi
    .fn<ChannelPort['receive']>()
    .mockResolvedValueOnce(
      JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32001, message: 'Task not found' } }),
    )
    .mockResolvedValueOnce('not-json')
    .mockResolvedValueOnce(
      JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32001 } }),
    )
    .mockRejectedValueOnce(Error('TASK_LOST'))
  const river = await being({ [b.pubkey]: 'agent' }, {}, { identity: a })
  await being({ [a.pubkey]: 'agent' }, { receive }, { identity: b })
  const get = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'GetTask',
    params: { id: 'lost-task', historyLength: 0 },
  })
  for (const expected of ['Task not found', 'Unexpected token', 'TASK_NOT_FOUND', 'TASK_LOST']) {
    const reply = await collect(river.channel.call(b.pubkey, get, never))
    expect(reply).toHaveLength(1)
    expect(JSON.parse(reply[0]!)).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        id: 'lost-task',
        status: {
          state: 'TASK_STATE_FAILED',
          message: { parts: [{ text: expect.stringContaining('OUTCOME_UNKNOWN:') }] },
        },
      },
    })
    expect(reply[0]).toContain(expected)
  }
})

test('a non-stream unary request error keeps the detailed CHANNEL_ERROR reason', async () => {
  const [a, b] = [person(), person()]
  const receive = vi.fn<ChannelPort['receive']>().mockRejectedValueOnce(Error('BROKEN_PORT'))
  const river = await being({ [b.pubkey]: 'agent' }, {}, { identity: a })
  await being({ [a.pubkey]: 'agent' }, { receive }, { identity: b })
  const reply = await collect(
    river.channel.call(b.pubkey, JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'SendMessage', params: {} }), never),
  )
  expect(reply).toHaveLength(1)
  expect(JSON.parse(reply[0]!)).toEqual({
    jsonrpc: '2.0',
    id: 9,
    error: { code: -32000, message: 'CHANNEL_ERROR: BROKEN_PORT' },
  })
})

test('a slow long A2A request and reply streams through the real relay in order', async () => {
  const [a, b] = [person(), person()]
  const requestText = '请求'.repeat(20000)
  const long = '回复'.repeat(20000)
  const receive = vi.fn<ChannelPort['receive']>(async () =>
    (async function* () {
      await new Promise((resolve) => setTimeout(resolve, 40))
      yield task('WORKING')
      yield task('COMPLETED', long)
    })(),
  )
  const river = await being({ [b.pubkey]: 'agent' }, {}, { identity: a })
  await being({ [a.pubkey]: 'agent' }, { receive }, { identity: b })
  const body = rpc('SendStreamingMessage', requestText)
  const events = await collect(
    river.channel.call(b.pubkey, body, AbortSignal.timeout(15000)),
  )
  expect(events).toEqual([task('WORKING'), task('COMPLETED', long)])
  expect(receive.mock.calls[0]![1]).toBe(body)
})

test('one answer and a refused request both finish the call', async () => {
  const [a, b] = [person(), person()]
  const receive = vi
    .fn<ChannelPort['receive']>()
    .mockResolvedValueOnce(task('COMPLETED', 'ok'))
    .mockRejectedValueOnce(Error('UNKNOWN_CONTACT'))
  const river = await being({ [b.pubkey]: 'agent' }, {}, { identity: a })
  await being({ [a.pubkey]: 'agent' }, { receive }, { identity: b })
  const call = () => collect(river.channel.call(b.pubkey, rpc('GetTask', ''), never))
  expect(await call()).toEqual([task('COMPLETED', 'ok')])
  const refused = await call()
  expect(refused).toHaveLength(1)
  expect(JSON.parse(refused[0]!)).toMatchObject({
    jsonrpc: '2.0',
    id: 1,
    result: {
      id: 'unknown',
      status: {
        state: 'TASK_STATE_FAILED',
        message: { parts: [{ text: expect.stringContaining('CHANNEL_ERROR: UNKNOWN_CONTACT') }] },
      },
    },
  })
})

test('a call ends when its caller leaves or the channel closes', async () => {
  const silent = person()
  const river = await being({ [silent.pubkey]: 'agent' })
  const control = new AbortController()
  const call = (signal: AbortSignal) =>
    collect(river.channel.call(silent.pubkey, rpc('GetTask', ''), signal))
  const left = call(control.signal)
  setTimeout(() => control.abort(Error('GONE')), 50)
  await expect(left).rejects.toThrow('GONE')
  await expect(call(AbortSignal.abort(Error('EARLY')))).rejects.toThrow('EARLY')
  const open = call(never)
  setTimeout(() => void river.stop(), 50)
  await expect(open).rejects.toThrow('CLOSED')
})

test('the owner signs through the chat and only the asked owner can answer', async () => {
  const [ann, eve] = [human(), human()]
  const river = await being({ [ann.identity.pubkey]: 'human', [eve.identity.pubkey]: 'human' })
  const request = { challenge, path: [river.identity.pubkey] }
  const ask = (signal = never) => river.channel.authorize!(ann.identity.pubkey, request, signal)
  const reply = async (from: typeof ann, replyTo: string, signature?: string) =>
    from.box.send(river.identity.pubkey, consentAnswer(signature), { replyTo }).sent

  const pending = ask()
  await soon(() => expect(ann.inbox).toHaveLength(1))
  const { id } = ann.inbox[0]!
  expect(readRequest(ann.inbox[0]!)).toEqual(request)
  await reply(eve, id, signConsent(eve.identity, challenge))
  await reply(ann, 'f'.repeat(64), signConsent(eve.identity, challenge))
  const signature = signConsent(ann.identity, challenge)
  await reply(ann, id, signature)
  expect(await pending).toBe(signature)

  const refused = ask()
  await soon(() => expect(ann.inbox).toHaveLength(2))
  await reply(ann, ann.inbox[1]!.id)
  expect(await refused).toBeUndefined()

  const control = new AbortController()
  const late = ask(control.signal)
  await soon(() => expect(ann.inbox).toHaveLength(3))
  control.abort(Error('EXPIRED'))
  await expect(late).rejects.toThrow('EXPIRED')
  // Answers are controls. None of them became a message to the Being.
  expect(river.receive).not.toHaveBeenCalled()
})

test('a Being that owns a Body answers another Being', async () => {
  const [a, b] = [person(), person()]
  const signature = signConsent(b, challenge)
  const authorize = vi
    .fn<ChannelPort['authorize']>()
    .mockResolvedValueOnce(signature)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(Error('CLOSED'))
  const river = await being({ [b.pubkey]: 'agent' }, {}, { identity: a })
  await being({ [a.pubkey]: 'agent' }, { authorize }, { identity: b })
  const request = { challenge, path: [a.pubkey] }
  const ask = (id: string) => {
    const text = JSON.stringify({ ...JSON.parse(challenge), id })
    return river.channel.authorize!(b.pubkey, { ...request, challenge: text }, never)
  }
  expect(await ask('request')).toBe(signature)
  expect(await ask('refused')).toBeUndefined()
  expect(await ask('failed')).toBeUndefined()
  expect(authorize.mock.calls[0]).toEqual([a.pubkey, request])
})

test('malformed, expired and oversized frames are dropped', async () => {
  const bot = human()
  const state = memory(7200)
  const river = await being({ [bot.identity.pubkey]: 'agent' }, {}, { state })
  const frame = (data: unknown, type = 'x-a2a-request') =>
    bot.box.send(river.identity.pubkey, { text: '', parts: [{ type, data }] }).sent
  const valid = { call: crypto.randomUUID(), seq: 0, data: btoa('{}'), end: true }
  for (const change of [
    { call: 7 },
    { call: 'x'.repeat(65) },
    { seq: -1 },
    { seq: 1.5 },
    { seq: 100000 },
    { data: 7 },
    { data: '***' },
    { end: 'yes' },
  ])
    await frame({ ...valid, ...change })
  await frame(null)
  await frame({ ...valid, call: 'unknown' }, 'x-a2a-reply')
  await frame(valid)
  await soon(() => expect(river.receive).toHaveBeenCalledOnce())
  expect(vi.mocked(river.receive).mock.calls[0]![1]).toBe('{}')

  // An envelope from an hour ago would start work that nobody waits for any more.
  const early = Date.now() - 3600000
  vi.spyOn(Date, 'now').mockReturnValueOnce(early)
  const past = openMailbox({
    identity: bot.identity,
    relay: relay.url,
    since: 0,
    receive: vi.fn(),
  })
  open.push(past.close)
  await past.send(river.identity.pubkey, {
    text: '',
    parts: [{ type: 'x-a2a-request', data: { ...valid, call: 'old', data: btoa('old') } }],
  }).sent
  vi.restoreAllMocks()
  await frame({ ...valid, call: 'new', data: btoa('new') })
  await soon(() => expect(river.receive).toHaveBeenCalledTimes(2))
  expect(vi.mocked(river.receive).mock.calls[1]![1]).toBe('new')
})

test('unfinished requests from one contact cannot fill the memory', async () => {
  const bot = human()
  const river = await being({ [bot.identity.pubkey]: 'agent' })
  const frame = (data: object) =>
    bot.box.send(river.identity.pubkey, { text: '', parts: [{ type: 'x-a2a-request', data }] }).sent
  for (let i = 0; i < 9; i++) await frame({ call: 'c' + i, seq: 0, data: btoa('{') })
  // The oldest unfinished request made room, so its end arrives without a beginning.
  await frame({ call: 'c0', seq: 1, data: btoa('}'), end: true })
  await frame({ call: 'c8', seq: 1, data: btoa('}'), end: true })
  await soon(() => expect(river.receive).toHaveBeenCalledOnce())
})

test('a long reply reaches a person in full', async () => {
  const ann = human()
  const long = '😀好'.repeat(4000) + ' '.repeat(8000) + '😀好'.repeat(5000)
  const receive = async () => task('COMPLETED', long)
  const river = await being({ [ann.identity.pubkey]: 'human' }, { receive })
  await ann.say(river.identity, 'tell me everything')
  await soon(() => expect(ann.inbox.map(({ text }) => text).join('')).toBe(long.replace(/ +/, '')))
  expect(ann.inbox.length).toBeGreaterThan(1)
})

test('content above the limit is dropped by the receiver', async () => {
  const [a, b] = [person(), person()]
  const receive = vi.fn<ChannelPort['receive']>(async () => task('COMPLETED', 'x'.repeat(3000)))
  const river = await being({ [b.pubkey]: 'agent' }, {}, { identity: a, maxBytes: 2000 })
  await being({ [a.pubkey]: 'agent' }, { receive }, { identity: b, maxBytes: 2000 })
  const call = (text: string, signal = never) =>
    collect(river.channel.call(b.pubkey, rpc('GetTask', text), signal))
  await expect(call('short')).rejects.toThrow('TOO_LARGE')
  await expect(call('x'.repeat(3000), AbortSignal.timeout(300))).rejects.toThrow()
  expect(receive).toHaveBeenCalledOnce()
})

test('an authorization request is never repeated after a restart', async () => {
  const [bot, identity] = [human(), person()]
  const contacts = { [bot.identity.pubkey]: 'agent' as const }
  const state = memory()
  const first = await being(contacts, {}, { identity, state })
  await bot.box.send(identity.pubkey, consentRequest(challenge, [bot.identity.pubkey])).sent
  await soon(() => expect(readAnswer(bot.inbox[0]!)).toEqual({}))
  await first.stop()
  const second = await being({ ...contacts }, {}, { identity, state })
  const later = JSON.stringify({ ...JSON.parse(challenge), id: 'later' })
  await bot.box.send(identity.pubkey, consentRequest(later, [bot.identity.pubkey])).sent
  await soon(() => expect(second.authorize).toHaveBeenCalledOnce())
  expect(vi.mocked(second.authorize).mock.calls[0]![1].challenge).toBe(later)
})

test('a piece that arrives twice counts once', async () => {
  const bot = human()
  const river = await being({ [bot.identity.pubkey]: 'agent' })
  const frame = (data: object, text = '') =>
    bot.box.send(river.identity.pubkey, { text, parts: [{ type: 'x-a2a-request', data }] }).sent
  const first = { call: 'c', seq: 0, data: btoa('[') }
  await frame(first)
  await frame(first, 'again')
  await frame({ call: 'c', seq: 1, data: btoa(']'), end: true })
  await soon(() => expect(river.receive).toHaveBeenCalledOnce())
  expect(vi.mocked(river.receive).mock.calls[0]![1]).toBe('[]')
})

test('another contact cannot answer an open call', async () => {
  const [bob, eve] = [human(), human()]
  const river = await being({ [bob.identity.pubkey]: 'agent', [eve.identity.pubkey]: 'agent' })
  const events = collect(river.channel.call(bob.identity.pubkey, rpc('GetTask', ''), never))
  await soon(() => expect(bob.inbox).toHaveLength(1))
  const { call } = (bob.inbox[0]!.parts![0] as { data: { call: string } }).data
  const reply = (from: typeof bob, text: string) => {
    const data = { call, seq: 0, data: btoa(text), end: true }
    const parts = [{ type: 'x-a2a-reply', data }]
    return from.box.send(river.identity.pubkey, { text: '', parts }).sent
  }
  await reply(eve, 'forged')
  await reply(bob, 'genuine')
  const end = { call, seq: 1, data: '', last: true }
  const parts = [{ type: 'x-a2a-reply', data: end }]
  await bob.box.send(river.identity.pubkey, { text: '', parts }).sent
  expect(await events).toEqual(['genuine'])
})

test('an answer that arrives while the channel closes is kept for the next start', async () => {
  const ann = human()
  const state = memory()
  const add = vi.spyOn(state, 'add')
  let finish!: (reply: string) => void
  const receive = vi.fn<ChannelPort['receive']>(() => new Promise((resolve) => (finish = resolve)))
  const river = await being({ [ann.identity.pubkey]: 'human' }, { receive }, { state })
  await ann.say(river.identity, 'hi')
  await soon(() => expect(receive).toHaveBeenCalledOnce())
  await river.stop()
  finish(task('COMPLETED', 'late'))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(add).not.toHaveBeenCalled()
})

test('a completed encrypted RPC never runs again after a receiver restart', async () => {
  const bot = human(),
    identity = person(),
    state = memory()
  const peers = { [bot.identity.pubkey]: 'agent' as const }
  const first = await being(peers, {}, { identity, state })
  const frame = async (call: string) =>
    bot.box.send(identity.pubkey, {
      text: '',
      parts: [{ type: 'x-a2a-request', data: { call, seq: 0, data: btoa(call), end: true } }],
    }).sent
  await frame('old')
  await soon(() => expect(bot.inbox.length).toBeGreaterThanOrEqual(2))
  await first.stop()
  const second = await being(peers, {}, { identity, state })
  await frame('new')
  await soon(() => expect(second.receive).toHaveBeenCalled())
  expect(vi.mocked(second.receive).mock.calls.map((call) => call[1])).toEqual(['new'])
})

test('an addressed A2A exchange can receive its correlated response without a sender contact entry', async () => {
  const sender = person()
  const receiver = person()
  const remote = await being({ [sender.pubkey]: 'agent' }, {}, { identity: receiver })
  const local = await being({}, {}, { identity: sender })
  const controller = new AbortController()
  const response = await collect(
    local.channel.call(
      receiver.pubkey,
      rpc('SendStreamingMessage', 'addressed directly'),
      AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
      'agent',
    ),
  )
  expect(response[0]).toContain('hello')
  expect(remote.receive).toHaveBeenCalledWith(
    sender.pubkey,
    expect.stringContaining('addressed directly'),
    '1.0',
    expect.any(AbortSignal),
  )
  expect(local.receive).not.toHaveBeenCalled()
})

test('a person can send validated image parts to the Being and invalid parts stay ignored', async () => {
  const ann = human()
  const river = await being({ [ann.identity.pubkey]: 'human' })
  const image = {
    type: 'x-image' as const,
    id: '11111111-1111-4111-8111-111111111111',
    key: 'a'.repeat(43),
    iv: 'b'.repeat(16),
    mime: 'image/webp' as const,
    width: 640,
    height: 480,
  }
  await ann.box.send(river.identity.pubkey, { text: '', parts: [image] }).sent
  await soon(() => expect(river.receive).toHaveBeenCalledOnce())
  const body = JSON.parse(vi.mocked(river.receive).mock.calls[0]![1])
  expect(body.params.message.parts).toEqual([{ text: '[图片]' }, image])
  const loader = vi.fn(() => [{ mime: 'image/png' as const, data: 'aGVsbG8=' }])
  const second = await being(
    { [ann.identity.pubkey]: 'human' },
    {},
    { images: { owner: 'owner', store: { attachments: loader } } },
  )
  await ann.box.send(second.identity.pubkey, { text: '', parts: [image] }).sent
  await soon(() => expect(second.receive).toHaveBeenCalledOnce())
  expect(JSON.parse(vi.mocked(second.receive).mock.calls[0]![1]).params.message).toMatchObject({
    attachments: [{ mime: 'image/png', data: 'aGVsbG8=' }],
  })
  expect(loader).toHaveBeenCalledWith('owner', [image])
  await ann.box.send(river.identity.pubkey, { text: '', parts: [{ type: 'x-other', data: {} }] }).sent
  await ann.box.send(river.identity.pubkey, { text: 'after' }).sent
  await soon(() => expect(river.receive).toHaveBeenCalledTimes(2))
  expect(JSON.parse(vi.mocked(river.receive).mock.calls[1]![1]).params.message.parts).toEqual([
    { text: 'after' },
  ])
})
