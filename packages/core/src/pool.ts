import type { Filter } from 'nostr-tools/filter'
import type { NostrEvent } from 'nostr-tools/pure'
import { type PublishResult, RelayClient, type RelayClientOptions } from './relay-client'

export interface PoolSubscriptionHandlers {
  onEvent(event: NostrEvent, relay: string): void
  /** Fires once, after every relay has sent EOSE (or closed the subscription). */
  onEose?(): void
}

export const SEEN_CACHE_SIZE = 10_000

export class RelayPool {
  readonly relays: RelayClient[]

  constructor(urls: string[], opts: RelayClientOptions = {}) {
    this.relays = [...new Set(urls)].map((url) => new RelayClient(url, opts))
  }

  connect(): void {
    for (const relay of this.relays) relay.connect()
  }

  close(): void {
    for (const relay of this.relays) relay.close()
  }

  subscribe(filters: Filter[], handlers: PoolSubscriptionHandlers): { close(): void } {
    const seen = new Set<string>()
    let remaining = this.relays.length
    const done = () => {
      if (--remaining === 0) handlers.onEose?.()
    }
    const subs = this.relays.map((relay) =>
      relay.subscribe(filters, {
        onEvent: (event) => {
          if (seen.has(event.id)) return
          seen.add(event.id)
          if (seen.size > SEEN_CACHE_SIZE) seen.delete(seen.values().next().value as string)
          handlers.onEvent(event, relay.url)
        },
        onEose: done,
        onClosed: done,
      }),
    )
    if (this.relays.length === 0) handlers.onEose?.()
    return {
      close: () => {
        for (const sub of subs) sub.close()
      },
    }
  }

  publish(event: NostrEvent): Promise<PublishResult[]> {
    return Promise.all(this.relays.map((relay) => relay.publish(event)))
  }
}
