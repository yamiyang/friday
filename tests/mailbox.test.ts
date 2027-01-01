import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SqliteEventStore, startRelay, type RunningRelay } from '../apps/relay/src/index'
import {
  createIdentity,
  openMailbox,
  sealMessage,
  type ChatMessage,
  type Identity,
} from '../packages/core/src/index'

const person = () => createIdentity().identity
let records: SqliteEventStore
let relay: RunningRelay
const boxes = new Set<{ close(): void }>()
beforeEach(async () => {
  records = new SqliteEventStore(':memory:')
  relay = await startRelay({ host: '127.0.0.1', port: 0, store: records })
})
afterEach(async () => {
  for (const box of boxes) box.close()
  boxes.clear()
  await relay.close()
  await records.close()
})
function open(identity: Identity, since = 0, url = relay.url) {
  const inbox: ChatMessage[] = []
  const receive = vi.fn((message: ChatMessage) => void inbox.push(message))
  const relayOptions = { minBackoffMs: 10, maxBackoffMs: 20, publishTimeoutMs: 100 }
  const box = openMailbox({ identity, relay: url, since, receive, relayOptions, retryMs: 10 })
  boxes.add(box)
  return { box, inbox, receive }
}
const text = (inbox: ChatMessage[]) => inbox.map((message) => message.text)

it('delivers stored messages oldest first and then new ones', async () => {
  const [ann, bob] = [person(), person()]
  // Stored messages can arrive from the relay in any order; the mailbox sorts them by time.
  for (const [content, createdAt] of [
    ['second', 20],
    ['first', 10],
  ] as const) {
    const { wraps } = sealMessage(ann, [bob.pubkey], { text: content }, { createdAt })
    await records.save(wraps[0]!.event)
  }
  const { inbox } = open(bob)
  await vi.waitFor(() => expect(text(inbox)).toEqual(['first', 'second']), { timeout: 15000 })
  const sender = open(ann)
  const { id, sent } = sender.box.send(bob.pubkey, { text: 'third' }, { replyTo: inbox[0]!.id })
  await sent
  await vi.waitFor(() => expect(inbox).toHaveLength(3), { timeout: 15000 })
  expect(inbox[2]).toMatchObject({ id, author: ann.pubkey, replyTo: inbox[0]!.id })
  // No copy goes to the sender, and nobody else can open the envelope.
  expect(sender.inbox).toEqual([])
  expect(await records.query([{ '#p': [ann.pubkey] }], 10)).toEqual([])
})

it('keeps messages sent within one second in send order', async () => {
  const [ann, bob] = [person(), person()]
  const at = Math.floor(Date.now() / 1000)
  vi.spyOn(Date, 'now').mockReturnValue(at * 1000)
  try {
    const a = open(ann)
    const b = open(bob)
    for (const content of ['one', 'two']) await a.box.send(bob.pubkey, { text: content }).sent
    await vi.waitFor(() => expect(text(b.inbox)).toEqual(['one', 'two']), { timeout: 15000 })
    expect(b.inbox[0]!.createdAt).toBe(at)
    expect(b.inbox[1]!.createdAt).toBe(at + 1)
    await b.box.send(ann.pubkey, { text: 'three' }).sent
    await vi.waitFor(() => expect(text(a.inbox)).toEqual(['three']), { timeout: 15000 })
    expect(a.inbox[0]!.createdAt).toBe(at + 2)
  } finally {
    vi.restoreAllMocks()
  }
})

it('ignores messages from before it existed and envelopes it cannot open', async () => {
  const [ann, bob] = [person(), person()]
  const sender = open(ann)
  vi.spyOn(Date, 'now').mockReturnValueOnce(1000)
  await sender.box.send(bob.pubkey, { text: 'old' }).sent
  vi.restoreAllMocks()
  const { inbox } = open(bob, Math.floor(Date.now() / 1000) - 5)
  const [event] = await records.query([{ '#p': [bob.pubkey] }], 1)
  await sender.box.send(bob.pubkey, { text: 'new' }).sent
  await vi.waitFor(() => expect(text(inbox)).toEqual(['new']), { timeout: 15000 })
  expect(event).toBeDefined()
})

it('keeps trying until the relay accepts the message', async () => {
  const [ann, bob] = [person(), person()]
  const { port } = relay
  await relay.close()
  const { box } = open(ann, 0, `ws://127.0.0.1:${port}`)
  const { sent } = box.send(bob.pubkey, { text: 'hello' })
  await new Promise((resolve) => setTimeout(resolve, 250))
  relay = await startRelay({ host: '127.0.0.1', port, store: records })
  await sent
  expect(await records.query([{ '#p': [bob.pubkey] }], 10)).toHaveLength(1)
})

it('stops trying when the caller leaves or the mailbox closes', async () => {
  const [ann, bob] = [person(), person()]
  await relay.close()
  const { box } = open(ann)
  const control = new AbortController()
  const left = box.send(bob.pubkey, { text: '1' }, { signal: control.signal }).sent
  control.abort(Error('GONE'))
  await expect(left).rejects.toThrow('GONE')
  const open_ = box.send(bob.pubkey, { text: '2' }).sent
  box.close()
  await expect(open_).rejects.toThrow('CLOSED')
  relay = await startRelay({ host: '127.0.0.1', port: 0, store: records })
})

it('pages encrypted history past one relay window, then catches up again without redelivery', async () => {
  const [alice, bob] = [person(), person()]
  const send = async (index: number) => {
    const { wraps } = sealMessage(
      alice,
      [bob.pubkey],
      { text: String(index) },
      { createdAt: 100 + index },
    )
    await records.save(wraps[0]!.event)
  }
  await relay.close()
  const port = relay.port
  const restart = () => startRelay({ host: '127.0.0.1', port, store: records, maxLimit: 2 })
  relay = await restart()
  for (let i = 0; i < 5; i++) await send(i)
  const seen: string[] = []
  const box = openMailbox({
    identity: bob,
    relay: relay.url,
    since: 0,
    pageSize: 2,
    receive: (m) => seen.push(m.text),
    relayOptions: { minBackoffMs: 25, maxBackoffMs: 50 },
  })
  boxes.add(box)
  await vi.waitFor(() => expect(seen).toEqual(['0', '1', '2', '3', '4']), { timeout: 2500 })
  await relay.close()
  for (let i = 5; i < 9; i++) await send(i)
  relay = await restart()
  await vi.waitFor(() => expect(seen).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8']), {
    timeout: 2500,
  })
})
