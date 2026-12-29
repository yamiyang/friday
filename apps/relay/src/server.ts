import { isEphemeralKind, KIND_CLIENT_AUTH } from '@friday/schema'
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { type Filter, matchFilters } from 'nostr-tools/filter'
import { type NostrEvent, verifyEvent } from 'nostr-tools/pure'
import { type WebSocket, WebSocketServer } from 'ws'
import { canRead, isEvent, isFilter, sameRelay, TokenBucket, tagValue, wantsGiftWraps } from './policy'
import type { EventStore } from './store'
import { createCdn, type CdnOptions } from './cdn'

export interface RelayOptions {
  /** Sharing the listener with a website confines the relay to /relay. */
  http?: RequestListener
  cdn?: CdnOptions
  store: EventStore
  /** 0 picks a free port. */
  port?: number
  host?: string
  /** Public URL clients connect to; enables the NIP-42 `relay` tag check. */
  url?: string
  maxMessageBytes?: number
  eventsPerMinute?: number
  maxSubscriptions?: number
  maxFilters?: number
  maxLimit?: number
  /** Unix seconds. */
  now?: () => number
  /** Milliseconds, for rate limiting. */
  nowMs?: () => number
  name?: string
}

export interface RunningRelay {
  url: string
  port: number
  readonly connections: number
  close(): Promise<void>
}

const FUTURE_TOLERANCE = 15 * 60
const AUTH_WINDOW = 10 * 60

interface Context {
  store: EventStore
  url: string | undefined
  maxSubscriptions: number
  maxFilters: number
  maxLimit: number
  eventsPerMinute: number
  now: () => number
  nowMs: () => number
  connections: Set<Connection>
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

class Connection {
  readonly challenge = randomBytes(16).toString('hex')
  readonly authed = new Set<string>()
  readonly subs = new Map<string, Filter[]>()
  readonly #ws: WebSocket
  readonly #ctx: Context
  readonly #bucket: TokenBucket
  #queue: Promise<void> = Promise.resolve()

  constructor(ws: WebSocket, ctx: Context) {
    this.#ws = ws
    this.#ctx = ctx
    this.#bucket = new TokenBucket(ctx.eventsPerMinute, ctx.nowMs)
    ws.on('message', (data) => {
      const raw = String(data)
      this.#queue = this.#queue.then(() => this.#handle(raw))
    })
    ws.on('close', () => ctx.connections.delete(this))
    this.send(['AUTH', this.challenge])
  }

  send(message: unknown[]): void {
    this.#ws.send(JSON.stringify(message))
  }

  offer(event: NostrEvent): void {
    if (!canRead(event, this.authed)) return
    for (const [id, filters] of this.subs) if (matchFilters(filters, event)) this.send(['EVENT', id, event])
  }

  async #handle(raw: string): Promise<void> {
    let message: unknown
    try {
      message = JSON.parse(raw)
    } catch {
      return this.send(['NOTICE', 'invalid: bad json'])
    }
    if (!Array.isArray(message) || typeof message[0] !== 'string') {
      return this.send(['NOTICE', 'invalid: not a nostr message'])
    }
    const [type, ...args] = message as [string, ...unknown[]]
    switch (type) {
      case 'EVENT':
        return this.#onEvent(args[0])
      case 'REQ':
        return this.#onReq(args[0], args.slice(1))
      case 'CLOSE':
        this.subs.delete(String(args[0]))
        return
      case 'AUTH':
        return this.#onAuth(args[0])
      default:
        return this.send(['NOTICE', `unsupported: ${type}`])
    }
  }

  async #onEvent(input: unknown): Promise<void> {
    if (!isEvent(input)) return this.send(['OK', '', false, 'invalid: malformed event'])
    const event = input
    const reject = (reason: string) => this.send(['OK', event.id, false, reason])
    if (!this.#bucket.take()) return reject('rate-limited: slow down')
    if (!verifyEvent(event)) return reject('invalid: bad signature')
    if (event.created_at > this.#ctx.now() + FUTURE_TOLERANCE) return reject('invalid: created_at is in the future')
    if (event.kind === KIND_CLIENT_AUTH) return reject('invalid: auth events are not published')
    if (isEphemeralKind(event.kind)) {
      this.send(['OK', event.id, true, ''])
      return this.#broadcast(event)
    }
    let result: Awaited<ReturnType<EventStore['save']>>
    try {
      result = await this.#ctx.store.save(event)
    } catch (err) {
      return reject(`error: ${errorMessage(err)}`)
    }
    if (result === 'stale') return reject('invalid: a newer version of this event exists')
    this.send(['OK', event.id, true, result === 'duplicate' ? 'duplicate: already have this event' : ''])
    if (result === 'saved') this.#broadcast(event)
  }

  #broadcast(event: NostrEvent): void {
    for (const connection of this.#ctx.connections) connection.offer(event)
  }

  async #onReq(subId: unknown, filters: unknown[]): Promise<void> {
    if (typeof subId !== 'string' || subId.length === 0 || subId.length > 64) {
      return this.send(['NOTICE', 'invalid: bad subscription id'])
    }
    const closed = (reason: string) => this.send(['CLOSED', subId, reason])
    if (filters.length === 0 || filters.length > this.#ctx.maxFilters || !filters.every(isFilter)) {
      return closed('invalid: bad filters')
    }
    if (!this.subs.has(subId) && this.subs.size >= this.#ctx.maxSubscriptions) {
      return closed('rate-limited: too many subscriptions')
    }
    if (wantsGiftWraps(filters) && this.authed.size === 0) {
      return closed('auth-required: gift wraps are only delivered to their authenticated recipient')
    }
    this.subs.set(subId, filters)
    let events: NostrEvent[]
    try {
      events = await this.#ctx.store.query(filters, this.#ctx.maxLimit)
    } catch (err) {
      this.subs.delete(subId)
      return closed(`error: ${errorMessage(err)}`)
    }
    for (const event of events) if (canRead(event, this.authed)) this.send(['EVENT', subId, event])
    this.send(['EOSE', subId])
  }

  async #onAuth(input: unknown): Promise<void> {
    const id = isEvent(input) ? input.id : ''
    const reject = (reason: string) => this.send(['OK', id, false, reason])
    if (!isEvent(input) || input.kind !== KIND_CLIENT_AUTH || !verifyEvent(input)) {
      return reject('invalid: bad auth event')
    }
    if (tagValue(input, 'challenge') !== this.challenge) return reject('invalid: challenge mismatch')
    if (Math.abs(this.#ctx.now() - input.created_at) > AUTH_WINDOW) return reject('invalid: auth event expired')
    if (this.#ctx.url && !sameRelay(tagValue(input, 'relay') ?? '', this.#ctx.url)) return reject('invalid: wrong relay')
    this.authed.add(input.pubkey)
    this.send(['OK', id, true, ''])
  }
}

export function relayInfo(name: string) {
  return {
    name,
    description: 'Friday relay: end-to-end encrypted, AI-native messaging (NIP-17 / NIP-59).',
    version: '0.1.0',
    supported_nips: [1, 11, 17, 42, 44, 59],
    limitation: { auth_required: false, restricted_writes: false },
  }
}

export async function startRelay(opts: RelayOptions): Promise<RunningRelay> {
  const ctx: Context = {
    store: opts.store,
    url: opts.url,
    maxSubscriptions: opts.maxSubscriptions ?? 20,
    maxFilters: opts.maxFilters ?? 10,
    maxLimit: opts.maxLimit ?? 500,
    eventsPerMinute: opts.eventsPerMinute ?? 120,
    now: opts.now ?? (() => Math.floor(Date.now() / 1000)),
    nowMs: opts.nowMs ?? Date.now,
    connections: new Set(),
  }
  const info = JSON.stringify(relayInfo(opts.name ?? 'friday'))
  const cdn = opts.cdn ? await createCdn(opts.cdn, opts.url, ctx.now) : undefined
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (opts.http && req.url !== '/relay') {
      opts.http(req, res)
      return
    }
    if (req.url?.startsWith('/relay?cdn')) {
      if (cdn) void cdn.handle(req, res)
      else { res.writeHead(503, { 'cache-control': 'no-store' }); res.end('CDN disabled') }
      return
    }
    if (String(req.headers.accept).includes('application/nostr+json')) {
      res.writeHead(200, { 'content-type': 'application/nostr+json', 'access-control-allow-origin': '*' })
      res.end(info)
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('Friday relay. Connect with a Nostr / Friday client over WebSocket.\n')
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port ?? 7447, opts.host, resolve)
  })
  // Attach after a successful listen so listen errors reject instead of being re-emitted by ws.
  const path = opts.http ? '/relay' : undefined
  const wss = new WebSocketServer({ server, path, maxPayload: opts.maxMessageBytes ?? 256 * 1024 })
  wss.on('connection', (ws) => {
    ctx.connections.add(new Connection(ws, ctx))
  })
  const { port } = server.address() as AddressInfo
  const host = !opts.host || opts.host === '0.0.0.0' ? '127.0.0.1' : opts.host
  return {
    url: `ws://${host}:${port}${path ?? ''}`,
    port,
    get connections() {
      return ctx.connections.size
    },
    close: async () => {
      await cdn?.close()
      for (const client of wss.clients) client.terminate()
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
