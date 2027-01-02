import { KIND_GIFT_WRAP, parseProfile, UserSeedSchema, type Profile, type MessageContent } from '@friday/schema'
import * as nip19 from 'nostr-tools/nip19'
import type { Filter } from 'nostr-tools/filter'
import { finalizeEvent, verifyEvent, type NostrEvent } from 'nostr-tools/pure'
import { CONVERSATION_ID, conversationId, uniqueSorted } from './conversation'
import { Emitter } from './emitter'
import { EncryptedOutbox } from './outbox'
import { AgentActivityTracker, isAgentActivityControl } from './activity'
import { HumanTypingTracker, humanTypingPart, isHumanTypingControl, HUMAN_TYPING_WINDOW_MS, type HumanTyping } from './human-typing'
import { FridayError } from './errors'
import { authenticatedDeviceControl, deviceControlPart, isDeviceControl, parseDeviceControl, type DeviceControl } from './device-control'
import { type Identity, parsePubkey, shortKey } from './identity'
import { createGroup, type GroupKey, groupFromSecretKey } from './group'
import type { ChatMessage } from './message'
import { RelayPool } from './pool'
import { createUserSeed } from './profile'
import type { PublishResult, RelayClientOptions, SocketFactory } from './relay-client'
import type { AgentInfo, ChatStore, Contact, ListMessagesOptions } from './store'
import { openWrapAs, sealGroupMessage, sealMessage } from './wrap'

export const LAST_SEEN_KEY = 'lastSeen'
/** Groups this device joined, persisted in the store as JSON (`StoredGroup[]`). */
export const GROUPS_KEY = 'groups'
/** The name shown next to my messages in group chats. */
export const PROFILE_NAME_KEY = 'profile.name'
export const PROFILE_SEED_KEY = 'profile.friday_seed'
/** NIP-59 wraps are back-dated by up to two days; widen the resume window accordingly. */
export const WRAP_JITTER_SECONDS = 2 * 24 * 60 * 60 + 600

export interface FridayClientOptions {
  identity: Identity
  store: ChatStore
  relays: string[]
  createSocket?: SocketFactory
  relayOptions?: Omit<RelayClientOptions, 'createSocket' | 'signAuth'>
  /** Unix seconds. */
  now?: () => number
  /** Max time `start()` waits for stored events before resolving. */
  syncTimeoutMs?: number
}

export interface ResolvedConversation {
  id: string
  participants: string[]
}

export interface ConversationView extends ResolvedConversation {
  peers: string[]
  title: string
  /** True when someone outside your contacts started or is part of it. */
  isRequest: boolean
  lastMessage: ChatMessage
  /** Present on shared-key group conversations. */
  group?: { id: string; name: string }
}

/** A group membership as persisted in the store. */
export interface StoredGroup {
  id: string
  name: string
  nsec: string
}

export interface SendResult {
  message: ChatMessage
  results: PublishResult[]
}

export type ClientEvents = {
  /** Authenticated transport only. Consumers MUST authorize owner/paired-agent before executing. */
  deviceControl: [ChatMessage]
  humanTyping: []
  activity: []
  message: [ChatMessage]
  profile: [string]
  error: [unknown]
}

export class FridayClient extends Emitter<ClientEvents> {
  readonly identity: Identity
  readonly store: ChatStore
  readonly pool: RelayPool
  readonly activity: AgentActivityTracker
  readonly humanTyping: HumanTypingTracker
  readonly #typingSends = new Map<string, HumanTyping>()
  readonly outbox: EncryptedOutbox
  #outboxTimer?: ReturnType<typeof setInterval>
  readonly #now: () => number
  readonly #controlSeen = new Set<string>()
  readonly #messageTimes = new Map<string, number>()
  readonly #syncTimeout: number
  #subscription: { close(): void } | undefined
  #lastSeen = 0
  #chain: Promise<void> = Promise.resolve()
  #groups = new Map<string, { name: string; key: GroupKey }>()
  #groupsLoad: Promise<void> | undefined
  #groupChanges: Promise<void> = Promise.resolve()
  #seedWork: Promise<string> | undefined
  #profileSubscription: { close(): void } | undefined
  #watchedProfiles = new Set<string>()
  #profileSynced = false
  #profileDirty = false
  #profileReady: Promise<void> = Promise.resolve()
  #finishProfileSync: (() => void) | undefined

  constructor(opts: FridayClientOptions) {
    super()
    this.identity = opts.identity
    this.activity = new AgentActivityTracker(opts.identity.pubkey)
    this.humanTyping = new HumanTypingTracker(opts.identity.pubkey)
    this.outbox = new EncryptedOutbox(opts.store, opts.identity.pubkey)
    this.store = opts.store
    this.#now = opts.now ?? (() => Math.floor(Date.now() / 1000))
    this.#syncTimeout = opts.syncTimeoutMs ?? 5000
    this.pool = new RelayPool(opts.relays, {
      ...opts.relayOptions,
      createSocket: opts.createSocket,
      // Signs with the identity and every known group key; reads live from #groups.
      // `finalizeEvent` mutates its template, so each signer needs a fresh copy.
      signAuth: (template) => {
        const fresh = (): typeof template => ({ ...template, tags: template.tags.map((t) => [...t]) })
        return [
          finalizeEvent(fresh(), opts.identity.secretKey),
          ...[...this.#groups.values()].map((g) => finalizeEvent(fresh(), g.key.secretKey)),
        ]
      },
    })
  }

  get pubkey(): string {
    return this.identity.pubkey
  }

  /** Connects, subscribes to our inbox (and every joined group) and resolves once stored history is synced (or timeout). */
  async start(): Promise<void> {
    if (this.#subscription) return
    await this.#loadGroups()
    this.#profileDirty = (await this.store.getMeta('profile.dirty')) === 'true'
    this.watchProfiles([this.pubkey, ...(await this.store.listContacts()).map((c) => c.pubkey)])
    this.#lastSeen = Number((await this.store.getMeta(LAST_SEEN_KEY)) ?? 0)
    const filters: Filter[] = [
      {
        kinds: [KIND_GIFT_WRAP],
        '#p': [this.identity.pubkey],
        ...(this.#lastSeen > 0 && { since: this.#lastSeen - WRAP_JITTER_SECONDS }),
      },
    ]
    // Groups sync from their own per-group high-water mark (absent → full history).
    for (const [id] of this.#groups) {
      const seen = Number((await this.store.getMeta(`group-seen:${id}`)) ?? 0)
      filters.push({
        kinds: [KIND_GIFT_WRAP],
        '#p': [id],
        ...(seen > 0 && { since: seen - WRAP_JITTER_SECONDS }),
      })
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, this.#syncTimeout)
      this.#subscription = this.pool.subscribe(filters, {
        onEvent: (event) => this.#enqueue(event),
        onEose: () => {
          clearTimeout(timer)
          resolve()
        },
      })
      this.pool.connect()
    })
    await Promise.race([this.#profileReady, new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, this.#syncTimeout)
      void this.#profileReady.then(() => clearTimeout(timer))
    })])
    await this.#chain
    await this.ensureMySeed()
    if (this.#profileSynced) await this.#publishProfile()
    await this.outbox.flush(event => this.pool.publish(event))
    this.#outboxTimer = setInterval(() => { void this.outbox.flush(event => this.pool.publish(event)).catch(error => this.emit('error', error)) }, 5000)
  }

  stop(): void {
    this.#typingSends.clear()
    this.humanTyping.clear()
    this.emit('humanTyping')
    clearInterval(this.#outboxTimer)
    this.#outboxTimer = undefined
    this.#profileSubscription?.close()
    this.#profileSubscription = undefined
    this.#profileSynced = false
    this.#finishProfileSync?.()
    this.#subscription?.close()
    this.#subscription = undefined
    this.pool.close()
  }

  /** Resolves when every event received so far has been processed. */
  idle(): Promise<void> {
    return this.#chain
  }

  #enqueue(wrap: NostrEvent): void {
    this.#chain = this.#chain.then(() => this.#ingest(wrap)).catch((err) => this.emit('error', err))
  }

  async #ingest(wrap: NostrEvent): Promise<void> {
    const message = openWrapAs([
      this.identity,
      ...[...this.#groups.values()].map((g) => ({ secretKey: g.key.secretKey, group: g.key.pubkey })),
    ], wrap)
    if (!message) return
    if (isDeviceControl(message)) {
      if (authenticatedDeviceControl(message, this.pubkey, Date.now())) {
        // Deduplicate encrypted rumor IDs, not request IDs: responses echo the original UUID.
        if (!this.#controlSeen.has(message.id)) {
          if (this.#controlSeen.size > 1024) this.#controlSeen.clear()
          this.#controlSeen.add(message.id)
          this.emit('deviceControl', message)
        }
      }
      return
    }
    if (isHumanTypingControl(message)) {
      if (this.humanTyping.accept(message)) this.emit('humanTyping')
      return
    }
    if (wrap.created_at > this.#lastSeen) {
      this.#lastSeen = wrap.created_at
      await this.store.setMeta(LAST_SEEN_KEY, String(wrap.created_at))
    }
    if (message.group && wrap.created_at > Number((await this.store.getMeta(`group-seen:${message.group}`)) ?? 0)) {
      await this.store.setMeta(`group-seen:${message.group}`, String(wrap.created_at))
    }
    if (isAgentActivityControl(message)) {
      const contact = await this.store.getContact(message.author)
      // Pairing is still mandatory; rejected controls update memory-only diagnostics too.
      this.activity.accept(message, Date.now(), !!contact?.agent)
      this.emit('activity')
      return
    }
    if (message.parts?.some(p => p.type === 'x-agent-capability')) {
      if (!this.#controlSeen.has(message.id)) {
        if (this.#controlSeen.size > 1024) this.#controlSeen.clear()
        this.#controlSeen.add(message.id)
        this.emit('message', message)
      }
      return
    }
    const stored = { ...message }
    delete stored.system
    if (await this.store.putMessage(stored)) this.emit('message', message)
  }

  /**
   * Accepts a conversation id, group id (known group key), npub / nprofile / hex pubkey, or a contact name.
   */
  async resolveConversation(target: string): Promise<ResolvedConversation> {
    await this.#loadGroups()
    const value = target.trim()
    if (this.#groups.has(value)) return { id: value, participants: uniqueSorted([this.identity.pubkey, value]) }
    if (CONVERSATION_ID.test(value)) {
      const [last] = await this.store.listMessages(value, { limit: 1 })
      if (!last) throw new FridayError('unknown_conversation', `Unknown conversation: ${value}`)
      return { id: value, participants: last.participants }
    }
    const pubkey = await this.#resolvePubkey(value)
    const participants = uniqueSorted([this.identity.pubkey, pubkey])
    return { id: conversationId(participants), participants }
  }

  async #resolvePubkey(value: string): Promise<string> {
    try {
      return parsePubkey(value).pubkey
    } catch (err) {
      const name = value.toLowerCase()
      const contact = (await this.store.listContacts()).find((c) => c.name?.toLowerCase() === name)
      if (contact) return contact.pubkey
      throw err
    }
  }

  /** Actual local input only. Peer must be a pubkey (not a conversation/group/name).
   * Sequence and terminal are consumed synchronously, independently of publication ACKs.
   * Best-effort encrypted ephemeral publication: no durable retry and no draft text.
   */
  sendHumanTyping(peer: string, active: boolean): Promise<SendResult | undefined> {
    const recipient = parsePubkey(peer).pubkey
    if (recipient === this.pubkey) return Promise.reject(new Error('Typing requires another person'))
    const now = Date.now()
    const previous = this.#typingSends.get(recipient)
    if (!active && (!previous || previous.state === 'stopped')) return Promise.resolve(undefined)
    for (const [key, d] of this.#typingSends) if (d.startedAt + HUMAN_TYPING_WINDOW_MS + 2000 <= now) this.#typingSends.delete(key)
    if (!this.#typingSends.has(recipient) && this.#typingSends.size >= 256) return Promise.reject(new Error('Typing capacity exceeded'))
    const renew = !previous || previous.state === 'stopped' || now - previous.startedAt >= HUMAN_TYPING_WINDOW_MS - 2000
    const startedAt = renew ? Math.max(now, (previous?.startedAt ?? 0) + 1) : previous.startedAt
    const d: HumanTyping = {
      v: 1, sender: this.pubkey, recipient, conversation: conversationId([this.pubkey, recipient]),
      stream: renew ? globalThis.crypto.randomUUID() : previous.stream,
      startedAt, seq: renew ? 1 : previous.seq + 1, state: active ? 'active' : 'stopped', at: Math.max(now, startedAt), ttl: 8000,
    }
    this.#typingSends.set(recipient, d)
    const sealed = sealMessage(this.identity, [recipient], { text: '', parts: [humanTypingPart(d)] }, { createdAt: Math.floor(now / 1000) })
    return this.#deliver(sealed)
  }

  /** Encrypted ephemeral DM transport, not execution authorization or durable delivery.
   * Responses retain the caller's original requestId. No history, unread, local event or outbox.
   */
  async sendDeviceControl(to: string, data: DeviceControl, publishGuard?: () => boolean): Promise<PublishResult[]> {
    const parsed = parseDeviceControl(data)
    if (!parsed) throw new Error('Invalid device control')
    const conversation = await this.resolveConversation(to)
    const peer = conversation.participants.find(p => p !== this.pubkey)
    if (!peer || this.#groups.has(to.trim()) || conversation.participants.length !== 2 || new Set(conversation.participants).size !== 2 || !conversation.participants.includes(this.pubkey) || conversation.id !== conversationId([this.pubkey, peer]) || parsed.sender !== this.pubkey || parsed.recipient !== peer || parsed.conversation !== conversation.id) throw new Error('Device control requires matching DM sender/recipient/conversation')
    const now = Date.now()
    if (parsed.expiresAt <= now || parsed.at > now + 2000) throw new Error('Expired or future device control')
    const sealed = sealMessage(this.identity, [peer], { text: '', parts: [deviceControlPart(parsed)] }, { createdAt: Math.floor(now / 1000) })
    // No await between this caller-owned synchronous gate and the first publication.
    if (publishGuard && !publishGuard()) return []
    return (await Promise.all(sealed.wraps.map(w => this.pool.publish(w.event)))).flat()
  }

  /** Later messages get later seconds, so a burst within one second keeps its send order. */
  async #messageTime(conversation: string): Promise<number> {
    const [last] = await this.store.listMessages(conversation, { limit: 1 })
    const at = Math.max(
      this.#now(),
      (last?.createdAt ?? 0) + 1,
      (this.#messageTimes.get(conversation) ?? 0) + 1,
    )
    this.#messageTimes.set(conversation, at)
    return at
  }

  /** Resolves with relay publication results. onQueued signals durable local acceptance, not delivery. */
  async send(
    target: string,
    content: MessageContent | string,
    opts: {
      replyTo?: string
      onQueued?: () => void
      onOutboxQueued?: () => void
      session?: { id: string; name?: string }
    } = {},
  ): Promise<SendResult> {
    await this.#loadGroups()
    const group = this.#groups.get(target.trim())
    const body = typeof content === 'string' ? { text: content } : content
    if (group) {
      const name = (await this.store.getMeta(PROFILE_NAME_KEY)) ?? ''
      const sealed = sealGroupMessage(this.identity, group.key.pubkey, name, body, {
        createdAt: await this.#messageTime(group.key.pubkey),
        replyTo: opts.replyTo,
        ...(opts.session && { session: opts.session }),
      })
      return this.#deliver(sealed, opts.onQueued, opts.onOutboxQueued)
    }
    const conversation = await this.resolveConversation(target)
    const { message, wraps } = sealMessage(this.identity, conversation.participants, body, {
      createdAt: await this.#messageTime(conversation.id),
      replyTo: opts.replyTo,
      ...(opts.session && { session: opts.session }),
    })
    return this.#deliver({ message, wraps }, opts.onQueued, opts.onOutboxQueued)
  }

  async #deliver(sealed: { message: ChatMessage; wraps: { recipient: string; event: NostrEvent }[] }, onQueued?: () => void, onOutboxQueued?: () => void): Promise<SendResult> {
    const control = isDeviceControl(sealed.message) || isHumanTypingControl(sealed.message) || isAgentActivityControl(sealed.message) || sealed.message.parts?.some(p => p.type === 'x-agent-capability')
    if (!control) {
      await this.outbox.enqueue(sealed.message.id, sealed.wraps)
      // Logical message is durable even if the history projection subsequently fails.
      onOutboxQueued?.()
      if (!sealed.message.group && sealed.message.author === this.pubkey && sealed.message.participants.length === 2) {
        const agent = sealed.message.participants.find(p => p !== this.pubkey)
        if (agent) {
          const paired = !!(await this.store.getContact(agent))?.agent
          this.activity.noteSend(agent, sealed.message.conversationId, paired)
          if (paired) this.activity.registerRequest(agent, sealed.message.conversationId, sealed.message.id)
          this.emit('activity')
        }
      }
      const stored = { ...sealed.message }
      delete stored.system
      await this.store.putMessage(stored)
    }
    if (!isDeviceControl(sealed.message) && !isHumanTypingControl(sealed.message) && !isAgentActivityControl(sealed.message)) this.emit('message', sealed.message)
    // Local durable acceptance only; never a relay ACK or recipient-delivery assertion.
    if (!control) onQueued?.()
    let results: PublishResult[] = []
    if (control) results = (await Promise.all(sealed.wraps.map(w => this.pool.publish(w.event)))).flat()
    else {
      const ids = new Set(sealed.wraps.map(w => w.event.id))
      await this.outbox.flush(async event => {
        const published = await this.pool.publish(event)
        if (ids.has(event.id)) results.push(...published)
        return published
      })
    }
    return { message: sealed.message, results }
  }

  async readMessages(target: string, opts?: ListMessagesOptions): Promise<ChatMessage[]> {
    const conversation = await this.resolveConversation(target)
    return this.store.listMessages(conversation.id, opts)
  }

  #contactWork: Promise<unknown> = Promise.resolve()

  /** Legacy stores serialize within this client only; built-ins are atomic across connections. */
  updateContact(pubkey: string, update: (existing: Contact | undefined) => Contact): Promise<Contact> {
    if (this.store.updateContact) return this.store.updateContact(pubkey, update)
    const work = this.#contactWork.then(async () => {
      const contact = update(await this.store.getContact(pubkey))
      await this.store.putContact(contact)
      return contact
    })
    this.#contactWork = work.catch(() => {})
    return work
  }

  async addContact(input: string, name?: string, opts: { agent?: AgentInfo } = {}): Promise<Contact> {
    const ref = parsePubkey(input)
    if (ref.pubkey === this.identity.pubkey) throw new FridayError('self_contact', 'Cannot add yourself')
    return this.updateContact(ref.pubkey, existing => {
      const contact: Contact = {
        pubkey: ref.pubkey,
        relays: ref.relays.length > 0 ? ref.relays : (existing?.relays ?? []),
        addedAt: existing?.addedAt ?? this.#now(),
        ...(existing?.incarnation ? { incarnation: existing.incarnation } : {}),
      }
      const finalName = name ?? existing?.name
      if (finalName) contact.name = finalName
      const agent = opts.agent ?? existing?.agent
      if (agent) contact.agent = agent
      return contact
    })
  }

  async removeContact(input: string): Promise<void> {
    const agent = parsePubkey(input).pubkey
    this.activity.clearAgent(agent)
    this.emit('activity')
    if (this.store.updateContact) await this.store.removeContact(agent)
    else {
      const work = this.#contactWork.then(() => this.store.removeContact(agent))
      this.#contactWork = work.catch(() => {})
      await work
    }
  }

  listContacts(): Promise<Contact[]> {
    return this.store.listContacts()
  }

  async displayName(pubkey: string): Promise<string> {
    if (pubkey === this.identity.pubkey) return 'me'
    return (await this.store.getContact(pubkey))?.name ?? shortKey(pubkey)
  }

  /** The name attached to my group messages (see `PROFILE_NAME_KEY`). */
  async myName(): Promise<string> {
    return (await this.store.getMeta(PROFILE_NAME_KEY)) ?? ''
  }

  async setMyName(name: string): Promise<void> {
    await this.store.setMeta(PROFILE_NAME_KEY, name.trim().slice(0, 64))
    await this.store.setMeta('profile.dirty', 'true')
    this.#profileDirty = true
    if (this.#profileSynced) await this.#publishProfile()
  }

  async mySeed(): Promise<string | undefined> {
    const seed = await this.store.getMeta(PROFILE_SEED_KEY)
    return UserSeedSchema.safeParse(seed).success ? seed : undefined
  }

  /** One persisted 128-bit random number. Public and never used for authentication. */
  ensureMySeed(): Promise<string> {
    this.#seedWork ??= (async () => {
      const existing = await this.mySeed()
      if (existing) return existing
      const publicSeed = (await this.profile(this.pubkey)).friday_seed
      if (publicSeed) {
        await this.store.setMeta(PROFILE_SEED_KEY, publicSeed)
        return publicSeed
      }
      const seed = createUserSeed()
      await this.store.setMeta(PROFILE_SEED_KEY, seed)
      this.#profileDirty = true
      this.emit('profile', this.pubkey)
      return seed
    })()
    return this.#seedWork
  }

  async profile(pubkey: string): Promise<Profile> {
    const raw = await this.store.getMeta(`profile.event:${pubkey}`)
    if (!raw) return {}
    try { return parseProfile((JSON.parse(raw) as NostrEvent).content) } catch { return {} }
  }

  /** Additive subscriptions to users, not shared group keys. */
  watchProfiles(pubkeys: string[]): void {
    const before = this.#watchedProfiles.size
    for (const pubkey of [this.pubkey, ...pubkeys]) {
      if (/^[0-9a-f]{64}$/.test(pubkey)) this.#watchedProfiles.add(pubkey)
    }
    if (this.#profileSubscription && before === this.#watchedProfiles.size) return
    if (!this.#profileSubscription && !this.#profileSynced) {
      this.#profileReady = new Promise((resolve) => { this.#finishProfileSync = resolve })
    }
    this.#profileSubscription?.close()
    this.#profileSubscription = this.pool.subscribe([{ kinds: [0], authors: [...this.#watchedProfiles] }], {
      onEvent: (event) => {
        this.#chain = this.#chain.then(() => this.#ingestProfile(event)).catch((err) => this.emit('error', err))
      },
      onEose: () => {
        if (this.pool.relays.length === 0) this.#finishProfileSync?.()
        if (this.pool.relays.some((relay) => relay.status === 'open')) {
          this.#chain = this.#chain.then(async () => {
            this.#profileSynced = true
            await this.ensureMySeed()
            if (this.#profileDirty) await this.#publishProfile()
            this.#finishProfileSync?.()
          }).catch((err) => this.emit('error', err))
        }
      },
    })
  }

  async #ingestProfile(event: NostrEvent): Promise<void> {
    if (event.kind !== 0 || !this.#watchedProfiles.has(event.pubkey)) return
    // Clone to avoid trusting nostr-tools' cached verification symbol on supplied objects.
    try { if (!verifyEvent(JSON.parse(JSON.stringify(event)))) return } catch { return }
    let data: unknown
    try { data = JSON.parse(event.content) } catch { return }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return
    const key = `profile.event:${event.pubkey}`
    const raw = await this.store.getMeta(key)
    if (raw) {
      const old = JSON.parse(raw) as NostrEvent
      if (old.created_at > event.created_at || (old.created_at === event.created_at && old.id <= event.id)) return
    }
    await this.store.setMeta(key, JSON.stringify(event))
    const profile = parseProfile(event.content)
    if (event.pubkey === this.pubkey) {
      if (profile.name !== undefined && !this.#profileDirty && (profile.name || await this.store.getMeta(PROFILE_NAME_KEY) !== undefined)) await this.store.setMeta(PROFILE_NAME_KEY, profile.name)
    }
    this.emit('profile', event.pubkey)
  }

  async #publishProfile(): Promise<void> {
    const profile = await this.profile(this.pubkey)
    const seed = await this.ensureMySeed()
    const name = await this.myName()
    if (!this.#profileDirty && profile.friday_seed === seed && (profile.name ?? '') === name) return
    const raw = await this.store.getMeta(`profile.event:${this.pubkey}`)
    const previous = raw ? (JSON.parse(raw) as NostrEvent).created_at : 0
    const event = finalizeEvent({ kind: 0, tags: [], created_at: Math.max(Math.floor(Date.now() / 1000), previous + 1), content: JSON.stringify({ ...profile, name, friday_seed: seed }) }, this.identity.secretKey)
    const results = await this.pool.publish(event)
    if (results.some((r) => r.ok)) {
      this.#profileDirty = false
      await this.store.setMeta('profile.dirty', 'false')
      await this.#ingestProfile(event)
    }
  }

  /** Groups this device has joined. */
  listGroups(): StoredGroup[] {
    return [...this.#groups.entries()].map(([id, g]) => ({ id, name: g.name, nsec: nip19.nsecEncode(g.key.secretKey) }))
  }

  /** Creates a group and joins it; returns the key so the caller can build invite links. */
  async createGroup(name: string): Promise<GroupKey> {
    const key = createGroup()
    await this.joinGroup(key, name)
    return key
  }

  /**
   * Joins (or renames) a shared-key group: persists the key, re-authenticates so the relay will
   * serve the group's wraps, then re-syncs — pulling the group's full history for new members.
   */
  async joinGroup(key: GroupKey, name: string): Promise<void> {
    const change = this.#groupChanges.then(async () => {
      await this.#loadGroups()
      const existing = this.#groups.get(key.pubkey)
      this.#groups.set(key.pubkey, { name: (name || existing?.name || '群聊').slice(0, 64), key })
      try {
        await this.#saveGroups()
      } catch (error) {
        if (existing) this.#groups.set(key.pubkey, existing)
        else this.#groups.delete(key.pubkey)
        throw error
      }
      if (existing) return
      for (const relay of this.pool.relays) relay.reauthenticate()
      this.#subscription?.close()
      this.#subscription = undefined
      await this.start()
    })
    // A failed save must not prevent later operations from being attempted.
    this.#groupChanges = change.catch(() => {})
    await change
  }

  #loadGroups(): Promise<void> {
    if (!this.#groupsLoad) {
      this.#groupsLoad = this.#readGroups().catch((error) => {
        this.#groupsLoad = undefined
        throw error
      })
    }
    return this.#groupsLoad
  }

  async #readGroups(): Promise<void> {
    const raw = await this.store.getMeta(GROUPS_KEY)
    let list: unknown
    try {
      list = JSON.parse(raw ?? '[]')
    } catch {
      list = []
    }
    const groups = new Map<string, { name: string; key: GroupKey }>()
    for (const g of Array.isArray(list) ? (list as StoredGroup[]) : []) {
      if (typeof g?.id !== 'string' || typeof g?.nsec !== 'string' || !g.nsec.startsWith('nsec1')) continue
      try {
        const secretKey = nip19.decode(g.nsec as `nsec1${string}`).data as Uint8Array
        const key = groupFromSecretKey(secretKey)
        if (key.pubkey === g.id) groups.set(g.id, { name: g.name ?? '群聊', key })
      } catch {
        // Skip unreadable entries; a broken group must not block startup.
      }
    }
    this.#groups = groups
  }

  async #saveGroups(): Promise<void> {
    const list: StoredGroup[] = [...this.#groups.entries()].map(([id, g]) => ({ id, name: g.name, nsec: nip19.nsecEncode(g.key.secretKey) }))
    await this.store.setMeta(GROUPS_KEY, JSON.stringify(list))
  }

  async listConversations(): Promise<ConversationView[]> {
    await this.#loadGroups()
    const contacts = new Map((await this.store.listContacts()).map((c) => [c.pubkey, c]))
    const records = await this.store.listConversations()
    const views = await Promise.all(
      records.map(async (record) => {
        const group = this.#groups.get(record.id)
        if (group) {
          return {
            ...record,
            peers: [],
            title: group.name,
            isRequest: false,
            group: { id: record.id, name: group.name },
          }
        }
        const peers = record.participants.filter((p) => p !== this.identity.pubkey)
        const names = await Promise.all(peers.map((p) => this.displayName(p)))
        return {
          ...record,
          peers,
          title: names.join(', '),
          isRequest: peers.some((p) => !contacts.has(p)),
        }
      }),
    )
    // joined groups with no messages yet still show up in the list
    for (const [id, g] of this.#groups) {
      if (views.some((v) => v.id === id)) continue
      const participants = uniqueSorted([this.identity.pubkey, id])
      views.push({
        id,
        participants,
        peers: [],
        title: g.name,
        isRequest: false,
        lastMessage: {
          id: '',
          conversationId: id,
          author: this.identity.pubkey,
          participants,
          createdAt: this.#now(),
          text: '',
          group: id,
        },
        group: { id, name: g.name },
      })
    }
    return views
  }
}
