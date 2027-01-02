import type { Board, Part } from '@friday/schema'
import {
  BoardClient,
  FridayClient,
  chatInviteLink,
  consentAnswer,
  conversationId,
  createIdentity,
  importIdentity,
  normalizeMnemonic,
  parseChatInvite,
  parsePubkey,
  readAnswer,
  readConsent,
  readRequest,
  shortKey,
  signConsent,
  type ChatMessage,
  type Consent,
  validSessionId,
  type Identity,
} from '@friday/core'
import { IdbChatStore } from '@friday/store-idb'
import { LocalDraft } from './lib/drafts'
import { liveQuery } from 'dexie'

/** A Being asks this identity to allow one action on its Body. */
export type ConsentMessage = {
  details: Consent
  challenge: string
  path: string[]
  /** Undefined until this identity has answered. */
  allowed?: boolean
}
export type DirectSession = { id: string; title: string; createdAt: number; unread?: number }

type Message = {
  id: string
  text: string
  mine: boolean
  time: number
  pending?: boolean
  replyTo?: string
  consent?: ConsentMessage
  parts?: Part[]
  session?: string
  sessionId?: string
  sessionName?: string
}
/** One board for everyone, and an unrelated one for a single conversation. */
export type BoardPair = { public: Board; session: Board }
type Peer = {
  pubkey: string
  name: string
  request: boolean
  unread: number
  messages: Message[]
  sessions?: DirectSession[]
  /** What this contact shows to me, and what I show in this conversation. */
  boards?: BoardPair & { mine: Board }
}
export type DirectState = { connected: boolean; peers: Peer[]; board?: Board }

const accountKey = 'friday.chat.identity.v1'
const historySize = 500

/** Restore only unambiguous private material. Pasting a hex contact ID must not replace the account. */
export function restoreIdentity(input: string): void {
  const value = input.trim()
  if (!value.startsWith('nsec1') && !/\s/.test(value))
    throw new Error('Expected recovery words or an nsec')
  const identity = importIdentity(value)
  localStorage.setItem(
    accountKey,
    value.startsWith('nsec1') ? identity.nsec : normalizeMnemonic(value),
  )
}

function relayAddress(): string {
  const named = globalThis.document?.querySelector<HTMLMetaElement>('meta[name="friday-relay"]')
  const configured = named?.content ?? import.meta.env.VITE_FRIDAY_RELAY?.trim()
  const url = new URL(configured || location.origin.replace(/^http/, 'ws') + '/relay')
  if (
    !['ws:', 'wss:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  ) {
    throw new Error('Invalid Friday relay URL')
  }
  return url.href
}

/** The direct-message client neither publishes a public name nor subscribes to its address book. */
class PrivateClient extends FridayClient {
  override watchProfiles(): void {}
}

export function parseContact(input: string) {
  try {
    const invite = parseChatInvite(input.trim())
    const { pubkey } = invite?.inviter ?? parsePubkey(input)
    return { pubkey, name: invite?.name.trim() }
  } catch {
    // Never reflect pasted material (which may include a private key) in an error.
    throw new Error('Invalid contact or invite')
  }
}

function readMessage(row: ChatMessage, answers: Map<string, boolean>) {
  const request = readRequest(row)
  if (!request) return
  // A valid request always has readable details.
  return { ...request, details: readConsent(request.challenge)!, allowed: answers.get(row.id) }
}

type SessionBook = Record<string, { sessions: DirectSession[]; messages: Record<string, string> }>
const sessionBookKey = (owner: string) => 'friday.chat.direct.sessions.v1:' + owner
function readBook(storage: Storage, owner: string): SessionBook {
  try {
    const value = JSON.parse(storage.getItem(sessionBookKey(owner)) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as SessionBook) : {}
  } catch {
    return {}
  }
}
function writeBook(storage: Storage, owner: string, book: SessionBook) {
  storage.setItem(sessionBookKey(owner), JSON.stringify(book))
}
function decoratePeers(peers: Peer[], storage: Storage, owner: string): Peer[] {
  const book = readBook(storage, owner)
  return peers.map((peer) => {
    const entry = book[peer.pubkey]
    const sessions = new Map<string, DirectSession>()
    for (const session of entry?.sessions ?? [])
      sessions.set(session.id, { ...session, ...(session.id === 'default' && { title: peer.name }) })
    if (!sessions.has('default'))
      sessions.set('default', { id: 'default', title: peer.name, createdAt: 0 })
    const messageSessions = new Map<string, string>()
    const lastReceived = new Map<string, string>()
    const messages = peer.messages.map((message) => {
      let sessionId = validSessionId(message.sessionId) ? message.sessionId : undefined
      if (!sessionId && entry?.messages?.[message.id]) sessionId = entry.messages[message.id]
      if (!sessionId && message.replyTo) sessionId = messageSessions.get(message.replyTo)
      if (!sessionId) sessionId = 'default'
      messageSessions.set(message.id, sessionId)
      const received = message.sessionName?.trim().slice(0, 80)
      let session = sessions.get(sessionId)
      if (!session) {
        session = {
          id: sessionId,
          title: sessionId === 'default' ? peer.name : received || '新会话',
          createdAt: message.time,
        }
        sessions.set(sessionId, session)
        if (received) lastReceived.set(sessionId, received)
      } else if (sessionId !== 'default' && received) {
        const previous = lastReceived.get(sessionId)
        if (previous === undefined) lastReceived.set(sessionId, received)
        else if (previous !== received) {
          session.title = received
          lastReceived.set(sessionId, received)
        }
      }
      return { ...message, session: sessionId }
    })
    return {
      ...peer,
      messages,
      sessions: [...sessions.values()].map((session) =>
        session.id === 'default' ? { ...session, unread: peer.unread } : session,
      ),
    }
  })
}

/** Derive the UI atomically from IndexedDB. This also observes retries, relay replays and other tabs. */
async function listPeers(store: IdbChatStore, owner: string): Promise<Peer[]> {
  const [contacts, conversations, outbox] = await Promise.all([
    store.listContacts(),
    store.listConversations(),
    store.getMeta('friday:outbox:v1:' + owner),
  ])
  const pending = new Set<string>()
  if (outbox) for (const send of JSON.parse(outbox).sends) pending.add(send.id)
  const names = new Map(contacts.map((c) => [c.pubkey, c.name]))
  const peers = new Set<string>()
  for (const conversation of conversations) {
    const others = conversation.participants.filter((p) => p !== owner)
    if (others.length === 1) peers.add(others[0]!)
  }
  for (const pubkey of names.keys()) peers.add(pubkey)
  return Promise.all(
    [...peers].map(async (pubkey) => {
      const [rows, read] = await Promise.all([
        store.listMessages(conversationId([owner, pubkey]), { limit: historySize }),
        store.getMeta('read:' + pubkey),
      ])
      const seen = new Set<string>(read && JSON.parse(read))
      const answers = new Map<string, boolean>()
      for (const row of rows) {
        const answer = row.author === owner && row.replyTo && readAnswer(row)
        if (answer) answers.set(row.replyTo!, answer.signature !== undefined)
      }
      const messages = rows.map((row) => ({
        id: row.id,
        replyTo: row.replyTo,
        text: row.text,
        mine: row.author === owner,
        time: row.createdAt * 1000,
        pending: pending.has(row.id),
        consent: row.author === owner ? undefined : readMessage(row, answers),
        ...(row.parts && { parts: row.parts }),
        ...(row.sessionId !== undefined && { sessionId: row.sessionId }),
        ...(row.sessionName !== undefined && { sessionName: row.sessionName }),
      }))
      const unread = messages.filter((m) => !m.mine && !seen.has(m.id)).length
      return {
        pubkey,
        name: names.get(pubkey) ?? shortKey(pubkey),
        request: !names.has(pubkey),
        unread,
        messages,
      }
    }),
  )
}

function defaultTitle(peers: Peer[], pubkey: string): string {
  return peers.find((peer) => peer.pubkey === pubkey)?.name ?? '会话'
}

export class Direct {
  readonly identity: Pick<Identity, 'pubkey' | 'npub'>
  readonly #privateIdentity: Identity
  readonly #backup: string
  readonly #storage: Storage
  readonly #nameKey: string
  readonly #relay: string
  #client?: PrivateClient
  #boards?: BoardClient
  #dispose?: () => void
  #emit?: () => void
  #peers: Peer[] = []

  constructor() {
    this.#storage = localStorage
    const saved = this.#storage.getItem(accountKey)
    if (saved === null) {
      const fresh = createIdentity()
      this.#privateIdentity = fresh.identity
      this.#backup = fresh.mnemonic
      this.#storage.setItem(accountKey, fresh.mnemonic)
    } else {
      this.#privateIdentity = importIdentity(saved)
      this.#backup = saved
    }
    const { pubkey, npub } = this.#privateIdentity
    this.identity = { pubkey, npub }
    this.#nameKey = 'friday.chat.name.' + pubkey
    this.#relay = relayAddress()
  }

  get name(): string {
    return (
      this.#storage.getItem(this.#nameKey) ??
      'Nova ' + this.identity.pubkey.slice(0, 4).toUpperCase()
    )
  }

  async setName(name: string): Promise<void> {
    const trimmed = name.trim().slice(0, 64)
    if (!trimmed) throw new Error('Name cannot be empty')
    this.#storage.setItem(this.#nameKey, trimmed)
  }

  backup(): string {
    return this.#backup
  }

  invite(): string {
    return chatInviteLink(location.origin, this.identity.pubkey, this.name, [])
  }

  async start(onChange: (state: DirectState) => void): Promise<void> {
    this.stop()
    const store = new IdbChatStore('friday-chat-' + this.identity.pubkey)
    const client = new PrivateClient({
      identity: this.#privateIdentity,
      store,
      relays: [this.#relay],
      syncTimeoutMs: 1500,
    })
    this.#client = client
    const relay = client.pool.relays[0]!
    const me = client.pubkey
    const emit = () =>
      onChange({
        connected: relay.status === 'open',
        board: boards.get(me),
        peers: decoratePeers(this.#peers, this.#storage, me).map((peer) => {
          if (peer.request) return peer
          const id = peer.pubkey
          const session = boards.get(id, id)
          return { ...peer, boards: { public: boards.get(id), session, mine: boards.get(me, id) } }
        }),
      })
    const boards = new BoardClient(this.#privateIdentity, client.pool, emit)
    this.#boards = boards
    this.#emit = emit
    const off = relay.on('status', emit)
    const subscription = liveQuery(() =>
      store.db.transaction('r', store.db.tables, () => listPeers(store, client.pubkey)),
    ).subscribe((peers) => {
      this.#peers = peers
      boards.watch(peers.filter((peer) => !peer.request).map((peer) => peer.pubkey))
      emit()
    })
    this.#dispose = () => {
      off()
      subscription.unsubscribe()
      boards.close()
      client.stop()
    }
    try {
      await store.db.open()
      if (this.#client === client) await client.start()
    } finally {
      // A remount can interrupt startup while the core is still wiring subscriptions and timers.
      if (this.#client !== client) {
        client.stop()
        await store.close()
      } else {
        const dispose = this.#dispose
        this.#dispose = () => {
          dispose()
          void store.close()
        }
      }
    }
  }

  stop(): void {
    this.#emit = undefined
    this.#client = undefined
    this.#boards = undefined
    this.#dispose?.()
    this.#dispose = undefined
  }

  get #active(): PrivateClient {
    if (!this.#client) throw new Error('Direct messages are not running')
    return this.#client
  }

  async add(input: string, name?: string): Promise<string> {
    const target = parseContact(input)
    // Discard all relay hints. Only the operator-configured relay may receive a signed AUTH.
    const client = this.#active
    const existing = await client.store.getContact(target.pubkey)
    const label = name?.trim().slice(0, 64) || existing?.name || target.name || undefined
    await client.addContact(target.pubkey, label)
    return target.pubkey
  }

  draft(peer: string) {
    const id = peer === 'agent' ? 'friday-agent' : conversationId([this.identity.pubkey, peer])
    return new LocalDraft(this.#storage, this.#privateIdentity, id)
  }

  newSession(pubkey: string, title?: string): string {
    const book = readBook(this.#storage, this.identity.pubkey)
    const entry = book[pubkey] ?? { sessions: [], messages: {} }
    if (!entry.sessions.length)
      entry.sessions.push({
        id: 'default',
        title: defaultTitle(this.#peers, pubkey),
        createdAt: 0,
      })
    const id = crypto.randomUUID()
    entry.sessions.push({
      id,
      title: title?.trim().slice(0, 80) || '新会话',
      createdAt: Date.now(),
    })
    book[pubkey] = entry
    writeBook(this.#storage, this.identity.pubkey, book)
    this.#emit?.()
    return id
  }

  renameSession(pubkey: string, sessionId: string, name: string): void {
    const title = name.trim().slice(0, 80)
    if (!title) throw new Error('Name cannot be empty')
    const book = readBook(this.#storage, this.identity.pubkey)
    const entry = book[pubkey] ?? { sessions: [], messages: {} }
    if (!entry.sessions.length)
      entry.sessions.push({
        id: 'default',
        title: defaultTitle(this.#peers, pubkey),
        createdAt: 0,
      })
    const existing = entry.sessions.find((session) => session.id === sessionId)
    if (existing) existing.title = title
    else entry.sessions.push({ id: sessionId, title, createdAt: Date.now() })
    book[pubkey] = entry
    writeBook(this.#storage, this.identity.pubkey, book)
    this.#emit?.()
  }

  async send(
    pubkey: string,
    text: string,
    replyTo?: string,
    parts?: Part[],
    sessionId = 'default',
  ): Promise<string> {
    if (!text.trim() && !parts?.length) throw new Error('Message cannot be empty')
    const client = this.#active
    if (!(await client.store.getContact(pubkey)))
      throw new Error('Accept this request before replying')
    const peer = decoratePeers(this.#peers, this.#storage, this.identity.pubkey).find(
      (value) => value.pubkey === pubkey,
    )
    const book = readBook(this.#storage, this.identity.pubkey)
    const entry = book[pubkey] ?? { sessions: [], messages: {} }
    if (!entry.sessions.length)
      entry.sessions.push({
        id: 'default',
        title: defaultTitle(this.#peers, pubkey),
        createdAt: 0,
      })
    const known = peer?.sessions?.find((session) => session.id === sessionId)?.title
    const title =
      known ??
      entry.sessions.find((session) => session.id === sessionId)?.title ??
      '新会话'
    if (sessionId !== 'default') {
      const existing = entry.sessions.find((session) => session.id === sessionId)
      if (existing) existing.title = title
      else entry.sessions.push({ id: sessionId, title, createdAt: Date.now() })
    }
    const result = await client.send(
      pubkey,
      parts?.length ? { text: text.trim() ? text : '[图片]', parts } : text,
      {
        replyTo,
        ...(sessionId !== 'default' && {
          session: { id: sessionId, name: title },
        }),
      },
    )
    entry.messages[result.message.id] = sessionId
    book[pubkey] = entry
    writeBook(this.#storage, this.identity.pubkey, book)
    this.#emit?.()
    return result.message.id
  }

  /** Sign the exact action that was shown, or refuse it. */
  async decide(pubkey: string, id: string, allow: boolean): Promise<void> {
    const peer = this.#peers.find((p) => p.pubkey === pubkey)
    const consent = peer?.messages.find((message) => message.id === id)?.consent
    if (!consent || consent.allowed !== undefined || consent.details.expiresAt <= Date.now())
      throw new Error('This request is closed')
    const signature = allow ? signConsent(this.#privateIdentity, consent.challenge) : undefined
    await this.#active.send(pubkey, consentAnswer(signature), { replyTo: id })
  }

  /** Save my public board, or the one I show to a single contact. */
  async show(board: Board, pubkey?: string): Promise<void> {
    if (!this.#boards) throw new Error('Direct messages are not running')
    await this.#boards.publish(board, pubkey)
  }

  async read(pubkey: string): Promise<void> {
    const peer = this.#peers.find((p) => p.pubkey === pubkey)
    if (!peer?.unread) return
    // Record only displayed messages. Same-second or delayed deliveries remain unread.
    const ids = peer.messages.filter((m) => !m.mine).map((m) => m.id)
    await this.#active.store.transactMeta!('read:' + pubkey, (current) => {
      const merged = new Set<string>([...JSON.parse(current ?? '[]'), ...ids])
      return JSON.stringify([...merged].slice(-historySize))
    })
  }
}

export function createDirect(): Direct {
  return new Direct()
}
