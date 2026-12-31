import { emptyBoard, KIND_APP_DATA } from '@friday/schema'
import { finalizeEvent, type NostrEvent } from 'nostr-tools/pure'
import { expect, it, vi } from 'vitest'
import { BoardClient, createIdentity, type RelayPool } from '../src/index'

it('trusts neither the relay nor the order of its events', () => {
  let deliver!: (event: NostrEvent) => void
  const subscribe = vi.fn((_filters: unknown, handlers: { onEvent: typeof deliver }) => {
    deliver = handlers.onEvent
    return { close: vi.fn() }
  })
  const [me, friend] = [createIdentity().identity, createIdentity().identity]
  const changed = vi.fn()
  const client = new BoardClient(me, { subscribe } as unknown as RelayPool, changed)
  client.watch([friend.pubkey])
  client.watch([friend.pubkey])
  expect(subscribe).toHaveBeenCalledOnce()
  const event = (n: number, created_at: number) =>
    finalizeEvent(
      {
        kind: KIND_APP_DATA,
        created_at,
        tags: [['d', 'friday.board.v1']],
        content: JSON.stringify({ data: { n }, cards: [] }),
      },
      friend.secretKey,
    )
  const forged = { ...event(1, 10), content: '{"data":{"n":9},"cards":[]}' }
  // A copy drops the marker that lets the library skip a second check.
  deliver(JSON.parse(JSON.stringify(forged)))
  expect(client.get(friend.pubkey)).toEqual(emptyBoard())
  const current = event(2, 20)
  for (const item of [current, current, event(1, 10)]) deliver(item)
  // Newer events that hold no board change nothing.
  for (const content of ['{', '{"data":1}']) {
    const { kind, tags } = current
    deliver(finalizeEvent({ kind, tags, content, created_at: 30 }, friend.secretKey))
  }
  expect(client.get(friend.pubkey).data).toEqual({ n: 2 })
  expect(changed).toHaveBeenCalledOnce()
})
