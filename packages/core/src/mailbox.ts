import { KIND_GIFT_WRAP, type MessageContent } from '@friday/schema'
import { finalizeEvent, type NostrEvent } from 'nostr-tools/pure'
import { WRAP_JITTER_SECONDS } from './client'
import { conversationId } from './conversation'
import type { Identity } from './identity'
import { type ChatMessage, compareMessages } from './message'
import { SEEN_CACHE_SIZE } from './pool'
import { RelayClient, type RelayClientOptions, type Subscription } from './relay-client'
import { openWrap, sealMessage } from './wrap'

export interface MailboxOptions {
  identity: Identity
  relay: string
  /** Unix seconds. Earlier messages are ignored. */
  since: number
  receive(message: ChatMessage): void
  relayOptions?: Omit<RelayClientOptions, 'signAuth'>
  retryMs?: number
  pageSize?: number
  readiness?(ready: boolean): void
}
export interface Mailbox {
  /** The ID is known before the message leaves, so a reply can never come first. */
  send(
    to: string,
    content: MessageContent,
    options?: { replyTo?: string; signal?: AbortSignal },
  ): { id: string; sent: Promise<void> }
  close(): void
}

/** Stop waiting when the signal fires, even if the work never ends. */
export function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    signal.addEventListener('abort', stop, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

/** Encrypted messages for an identity without a screen. Nothing is written to disk. */
export function openMailbox(options: MailboxOptions): Mailbox {
  const { identity, relay, since, receive, relayOptions, retryMs = 2000 } = options
  const closing = new AbortController()
  const client = new RelayClient(relay, {
    ...relayOptions,
    signAuth: (template) => finalizeEvent(template, identity.secretKey),
  })
  // A relay returns stored messages newest first, so put them in order before delivery.
  let stored: ChatMessage[] | undefined = []
  // Later messages get later seconds, so a burst within one second keeps its send order.
  const times = new Map<string, number>()
  const note = (message: ChatMessage) =>
    times.set(
      message.conversationId,
      Math.max(times.get(message.conversationId) ?? 0, message.createdAt),
    )
  const filter = {
    kinds: [KIND_GIFT_WRAP],
    '#p': [identity.pubkey],
    since: Math.max(0, since - WRAP_JITTER_SECONDS),
  }
  const limit = options.pageSize ?? 500
  const seen = new Set<string>()
  let previous: Subscription | undefined
  // A wrap's timestamp is randomized. Page by the outer timestamp, then sort the
  // authenticated inner messages. Keep the original subscription for live traffic.
  function subscribe(until?: number, fridayAfter?: string) {
    let last = ''
    let count = 0
    let oldest = Infinity
    const page = { ...filter, limit, until, fridayAfter }
    const sub = client.subscribe([page], {
      onEvent(event) {
        count++
        if (event.created_at <= oldest) {
          oldest = event.created_at
          last = event.id
        }
        const message = openWrap(identity, event)
        if (!message || message.createdAt < since || seen.has(message.id)) return
        seen.add(message.id)
        if (seen.size > SEEN_CACHE_SIZE) seen.delete(seen.values().next().value!)
        note(message)
        if (stored) stored.push(message)
        else receive(message)
      },
      onEose() {
        if (until !== undefined) sub.close()
        // Friday orders equal timestamps by ascending envelope ID. A legacy relay
        // can ignore the cursor. Detect a repeated page before advancing by time.
        if (count >= limit && oldest >= filter.since) {
          previous =
            oldest === until && last <= fridayAfter!
              ? subscribe(oldest - 1)
              : subscribe(oldest, last)
        } else {
          const messages = stored!.sort(compareMessages)
          stored = undefined
          options.readiness?.(true)
          messages.forEach(receive)
        }
        count = 0
        oldest = Infinity
      },
    })
    return sub
  }
  subscribe()
  client.on('status', (state) => {
    if (state === 'disconnected') {
      options.readiness?.(false)
      previous?.close()
      stored ??= []
    }
  })
  client.connect()

  async function deliver(event: NostrEvent, signal: AbortSignal) {
    while (true) {
      if ((await until(client.publish(event), signal)).ok) return
      await until(new Promise((resolve) => setTimeout(resolve, retryMs)), signal)
    }
  }
  return {
    send(to, content, { replyTo, signal } = {}) {
      const conversation = conversationId([identity.pubkey, to])
      const createdAt = Math.max(Math.floor(Date.now() / 1000), (times.get(conversation) ?? 0) + 1)
      times.set(conversation, createdAt)
      const { message, wraps } = sealMessage(identity, [to], content, { createdAt, replyTo })
      const stop = AbortSignal.any([closing.signal, ...(signal ? [signal] : [])])
      return { id: message.id, sent: deliver(wraps[0]!.event, stop) }
    },
    close() {
      closing.abort(Error('CLOSED'))
      client.close()
    },
  }
}
