import { KIND_CLIENT_AUTH } from '@friday/schema'
import type { Filter } from 'nostr-tools/filter'
import type { EventTemplate, NostrEvent } from 'nostr-tools/pure'
import { Emitter } from './emitter'

/** Minimal surface shared by browser `WebSocket`, Node's global `WebSocket` and test fakes. */
export interface SocketLike {
  send(data: string): void
  close(): void
  onopen: ((ev: unknown) => void) | null
  onclose: ((ev: unknown) => void) | null
  onerror: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
}

export type SocketFactory = (url: string) => SocketLike

export const defaultSocketFactory: SocketFactory = (url) => new WebSocket(url) as unknown as SocketLike

export type AuthSigner = (template: EventTemplate) => NostrEvent | Promise<NostrEvent>

/** Signs one AUTH event per identity (own key + every group key) on the same connection. */
export type MultiAuthSigner = (template: EventTemplate) => NostrEvent[] | Promise<NostrEvent[]>

export type RelayStatus = 'idle' | 'connecting' | 'open' | 'disconnected' | 'closed'

export interface PublishResult {
  relay: string
  ok: boolean
  message: string
}

export interface SubscriptionHandlers {
  onEvent(event: NostrEvent): void
  onEose?(): void
  onClosed?(reason: string): void
}

export interface Subscription {
  readonly id: string
  close(): void
}

export interface RelayClientOptions {
  createSocket?: SocketFactory
  /** Signs NIP-42 AUTH challenges (one event, or one per identity for group keys). Without it the client never authenticates. */
  signAuth?: AuthSigner | MultiAuthSigner
  minBackoffMs?: number
  maxBackoffMs?: number
  publishTimeoutMs?: number
  now?: () => number
}

interface SubState {
  filters: Filter[]
  handlers: SubscriptionHandlers
  eosed: boolean
  authRetried: boolean
}

interface PendingPublish {
  event: NostrEvent
  resolve(result: PublishResult): void
  promise: Promise<PublishResult>
  timer: ReturnType<typeof setTimeout>
  authRetried: boolean
}

/**
 * Single-relay NIP-01 client with NIP-42 auth, automatic reconnect (exponential backoff) and
 * transparent re-subscription / re-publish after reconnects.
 */
export class RelayClient extends Emitter<{ status: [RelayStatus] }> {
  readonly url: string
  readonly #createSocket: SocketFactory
  readonly #signAuth: AuthSigner | MultiAuthSigner | undefined
  readonly #minBackoff: number
  readonly #maxBackoff: number
  readonly #publishTimeout: number
  readonly #now: () => number
  readonly #subs = new Map<string, SubState>()
  readonly #pending = new Map<string, PendingPublish>()
  #socket: SocketLike | undefined
  #status: RelayStatus = 'idle'
  #backoff: number
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined
  #authChallenge: string | undefined
  #authEventIds = new Set<string>()
  #authRoundOk = false
  #authed = false
  #authWaiters: (() => void)[] = []
  #counter = 0

  constructor(url: string, opts: RelayClientOptions = {}) {
    super()
    this.url = url
    this.#createSocket = opts.createSocket ?? defaultSocketFactory
    this.#signAuth = opts.signAuth
    this.#minBackoff = opts.minBackoffMs ?? 500
    this.#maxBackoff = opts.maxBackoffMs ?? 30_000
    this.#publishTimeout = opts.publishTimeoutMs ?? 10_000
    this.#now = opts.now ?? (() => Math.floor(Date.now() / 1000))
    this.#backoff = this.#minBackoff
  }

  get status(): RelayStatus {
    return this.#status
  }

  get authenticated(): boolean {
    return this.#authed
  }

  connect(): void {
    if (this.#status === 'open' || this.#status === 'connecting' || this.#status === 'disconnected') return
    this.#open()
  }

  close(): void {
    this.#setStatus('closed')
    clearTimeout(this.#reconnectTimer)
    const socket = this.#socket
    this.#socket = undefined
    this.#resetConnectionState()
    socket?.close()
    for (const id of [...this.#pending.keys()]) this.#settle(id, false, 'closed')
  }

  subscribe(filters: Filter[], handlers: SubscriptionHandlers): Subscription {
    const id = `s${++this.#counter}`
    this.#subs.set(id, { filters, handlers, eosed: false, authRetried: false })
    this.#send(['REQ', id, ...filters])
    return {
      id,
      close: () => {
        if (this.#subs.delete(id)) this.#send(['CLOSE', id])
      },
    }
  }

  publish(event: NostrEvent): Promise<PublishResult> {
    if (this.#status === 'closed') return Promise.resolve({ relay: this.url, ok: false, message: 'closed' })
    const existing = this.#pending.get(event.id)
    if (existing) return existing.promise
    let resolve!: (result: PublishResult) => void
    const promise = new Promise<PublishResult>((r) => {
      resolve = r
    })
    const timer = setTimeout(() => this.#settle(event.id, false, 'timeout'), this.#publishTimeout)
    this.#pending.set(event.id, { event, resolve, promise, timer, authRetried: false })
    this.#send(['EVENT', event])
    return promise
  }

  #setStatus(status: RelayStatus): void {
    this.#status = status
    this.emit('status', status)
  }

  #send(message: unknown[]): void {
    if (this.#status === 'open') (this.#socket as SocketLike).send(JSON.stringify(message))
  }

  #open(): void {
    this.#setStatus('connecting')
    let socket: SocketLike
    try {
      socket = this.#createSocket(this.url)
    } catch {
      this.#onDisconnect()
      return
    }
    this.#socket = socket
    socket.onopen = () => this.#onOpen(socket)
    socket.onmessage = (ev) => {
      if (socket === this.#socket) this.#handle(ev.data)
    }
    // Node reports a refused connection as an error without a close event.
    socket.onerror = socket.onclose = () => {
      if (socket === this.#socket) this.#onDisconnect()
    }
  }

  #onOpen(socket: SocketLike): void {
    if (socket !== this.#socket) return
    this.#backoff = this.#minBackoff
    this.#setStatus('open')
    for (const [id, sub] of this.#subs) {
      sub.eosed = false
      sub.authRetried = false
      this.#send(['REQ', id, ...sub.filters])
    }
    for (const pending of this.#pending.values()) {
      pending.authRetried = false
      this.#send(['EVENT', pending.event])
    }
  }

  #onDisconnect(): void {
    this.#socket = undefined
    this.#resetConnectionState()
    this.#setStatus('disconnected')
    const delay = this.#backoff
    this.#backoff = Math.min(this.#backoff * 2, this.#maxBackoff)
    this.#reconnectTimer = setTimeout(() => this.#open(), delay)
  }

  #resetConnectionState(): void {
    this.#authed = false
    this.#authChallenge = undefined
    this.#authEventIds = new Set()
    this.#authWaiters = []
  }

  /** Only called for ids known to be pending (timers are cleared on settle). */
  #settle(id: string, ok: boolean, message: string): void {
    const pending = this.#pending.get(id) as PendingPublish
    clearTimeout(pending.timer)
    this.#pending.delete(id)
    pending.resolve({ relay: this.url, ok, message })
  }

  #whenAuthed(fn: () => void): void {
    if (this.#authed) fn()
    else this.#authWaiters.push(fn)
  }

  /**
   * Re-runs NIP-42 auth on the live connection with the current signers, e.g. after joining a
   * group (the relay only lets authenticated recipients read gift wraps).
   */
  reauthenticate(): void {
    if (!this.#signAuth || !this.#authChallenge || this.#status !== 'open') return
    this.#authed = false
    void this.#authenticate(this.#authChallenge).catch(() => {})
  }

  async #authenticate(challenge: string): Promise<void> {
    const signAuth = this.#signAuth as MultiAuthSigner
    const socket = this.#socket
    const template: EventTemplate = {
      kind: KIND_CLIENT_AUTH,
      created_at: this.#now(),
      tags: [
        ['relay', this.url],
        ['challenge', challenge],
      ],
      content: '',
    }
    const signed = await signAuth(template)
    const events: NostrEvent[] = Array.isArray(signed) ? signed : [signed]
    if (socket !== this.#socket) return
    this.#authRoundOk = false
    for (const event of events) {
      this.#authEventIds.add(event.id)
      this.#send(['AUTH', event])
    }
  }

  #handle(raw: unknown): void {
    let message: unknown
    try {
      message = JSON.parse(String(raw))
    } catch {
      return
    }
    if (!Array.isArray(message)) return
    const [type, a, b, c] = message as [unknown, string, unknown, unknown]
    switch (type) {
      case 'EVENT':
        this.#subs.get(a)?.handlers.onEvent(b as NostrEvent)
        return
      case 'EOSE': {
        const sub = this.#subs.get(a)
        if (sub && !sub.eosed) {
          sub.eosed = true
          sub.handlers.onEose?.()
        }
        return
      }
      case 'CLOSED':
        this.#onClosed(a, String(b ?? ''))
        return
      case 'OK':
        this.#onOk(a, b === true, String(c ?? ''))
        return
      case 'AUTH':
        if (this.#signAuth && typeof a === 'string') {
          this.#authChallenge = a
          void this.#authenticate(a).catch(() => {})
        }
        return
      default:
        return
    }
  }

  #onClosed(id: string, reason: string): void {
    const sub = this.#subs.get(id)
    if (!sub) return
    if (reason.startsWith('auth-required') && this.#signAuth && !sub.authRetried) {
      sub.authRetried = true
      this.#whenAuthed(() => {
        if (this.#subs.get(id) === sub) this.#send(['REQ', id, ...sub.filters])
      })
      return
    }
    this.#subs.delete(id)
    sub.handlers.onClosed?.(reason)
  }

  #onOk(id: string, ok: boolean, message: string): void {
    if (id !== undefined && this.#authEventIds.has(id)) {
      this.#authEventIds.delete(id)
      this.#authRoundOk = this.#authRoundOk || ok
      if (this.#authEventIds.size === 0) {
        this.#authed = this.#authRoundOk
        const waiters = this.#authWaiters
        this.#authWaiters = []
        for (const fn of waiters) fn()
      }
      return
    }
    const pending = this.#pending.get(id)
    if (!pending) return
    if (!ok && message.startsWith('auth-required') && this.#signAuth && !pending.authRetried) {
      pending.authRetried = true
      this.#whenAuthed(() => {
        if (this.#pending.get(id) === pending) this.#send(['EVENT', pending.event])
      })
      return
    }
    this.#settle(id, ok, message)
  }
}
