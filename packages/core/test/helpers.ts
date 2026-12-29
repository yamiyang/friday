import { matchFilters } from 'nostr-tools/filter'
import type { Filter } from 'nostr-tools/filter'
import type { NostrEvent } from 'nostr-tools/pure'
import type { SocketFactory, SocketLike } from '../src/relay-client'

/** Manually driven socket for deterministic RelayClient tests. */
export class FakeSocket implements SocketLike {
  readonly url: string
  sent: unknown[][] = []
  closed = false
  onopen: ((ev: unknown) => void) | null = null
  onclose: ((ev: unknown) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null

  constructor(url: string) {
    this.url = url
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data))
  }

  close(): void {
    this.closed = true
  }

  open(): void {
    this.onopen?.({})
  }

  receive(message: unknown): void {
    this.onmessage?.({ data: typeof message === 'string' ? message : JSON.stringify(message) })
  }

  drop(): void {
    this.onerror?.({})
    this.onclose?.({})
  }

  last(): unknown[] | undefined {
    return this.sent.at(-1)
  }
}

export function fakeFactory(): { factory: SocketFactory; sockets: FakeSocket[] } {
  const sockets: FakeSocket[] = []
  return {
    sockets,
    factory: (url) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket
    },
  }
}

/** Tiny in-process relay (no auth, no persistence rules) for FridayClient tests. */
export class MiniRelay {
  events: NostrEvent[] = []
  readonly sockets = new Set<MiniSocket>()
  rejectAll = false

  readonly factory: SocketFactory = () => {
    const socket = new MiniSocket(this)
    this.sockets.add(socket)
    queueMicrotask(() => {
      socket.onopen?.({})
      socket.deliver(['AUTH', 'mini-challenge'])
    })
    return socket
  }

  broadcast(event: NostrEvent): void {
    for (const socket of this.sockets) socket.offer(event)
  }
}

class MiniSocket implements SocketLike {
  readonly relay: MiniRelay
  readonly subs = new Map<string, Filter[]>()
  onopen: ((ev: unknown) => void) | null = null
  onclose: ((ev: unknown) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null

  constructor(relay: MiniRelay) {
    this.relay = relay
  }

  deliver(message: unknown[]): void {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(message) }))
  }

  offer(event: NostrEvent): void {
    for (const [id, filters] of this.subs) if (matchFilters(filters, event)) this.deliver(['EVENT', id, event])
  }

  send(data: string): void {
    const [type, ...rest] = JSON.parse(data) as [string, ...unknown[]]
    if (type === 'REQ') {
      const [id, ...filters] = rest as [string, ...Filter[]]
      this.subs.set(id, filters)
      for (const event of this.relay.events) if (matchFilters(filters, event)) this.deliver(['EVENT', id, event])
      this.deliver(['EOSE', id])
    } else if (type === 'EVENT') {
      const event = rest[0] as NostrEvent
      if (this.relay.rejectAll) {
        this.deliver(['OK', event.id, false, 'blocked: test'])
        return
      }
      this.relay.events.push(event)
      this.deliver(['OK', event.id, true, ''])
      this.relay.broadcast(event)
    } else if (type === 'CLOSE') {
      this.subs.delete(rest[0] as string)
    } else if (type === 'AUTH') {
      this.deliver(['OK', (rest[0] as NostrEvent).id, true, ''])
    }
  }

  close(): void {
    this.relay.sockets.delete(this)
  }
}

export const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
