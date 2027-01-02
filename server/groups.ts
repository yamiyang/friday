import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { KIND_GIFT_WRAP } from '../packages/schema/src/index'
import {
  createGroup,
  createIdentity,
  finalizeEvent,
  groupFromSecretKey,
  groupInviteLink,
  HEX64,
  importIdentity,
  openWrapAs,
  parseGroupInvite,
  RelayClient,
  sealGroupMessage,
  type ChatMessage,
  type NostrEvent,
} from '../packages/core/src/index'

export const groupSchema = `
CREATE TABLE IF NOT EXISTS groups (
 owner TEXT NOT NULL,
 id TEXT NOT NULL,
 payload BLOB NOT NULL,
 PRIMARY KEY(owner,id)
);
CREATE TABLE IF NOT EXISTS group_messages (
 owner TEXT NOT NULL,
 group_id TEXT NOT NULL,
 id TEXT NOT NULL,
 at INTEGER NOT NULL,
 payload BLOB NOT NULL,
 PRIMARY KEY(owner,group_id,id)
);
CREATE TABLE IF NOT EXISTS group_reads (
 owner TEXT NOT NULL,
 group_id TEXT NOT NULL,
 actor TEXT NOT NULL,
 read_at INTEGER NOT NULL,
 PRIMARY KEY(owner,group_id,actor)
);
`

export type GroupMember = {
  id: string
  name: string
  kind: 'human' | 'being' | 'agent'
  role: 'owner' | 'participant' | 'observer'
  address?: string
}
export type GroupMessage = {
  id: string
  groupId: string
  senderId: string
  senderName: string
  senderKind: 'human' | 'agent'
  role: 'user' | 'assistant'
  text: string
  urgent?: true
  at: number
}
export type GroupSummary = {
  id: string
  title: string
  members: GroupMember[]
  unread: number
  lastMessage: string
  lastAt: number
  createdAt: number
  updatedAt: number
}

export type BridgeMember = {
  id: string
  name: string
  kind: 'human' | 'agent'
  role: 'participant' | 'observer'
}
export type BridgeGroupInfo = { id: string; title: string; members: BridgeMember[] }
export type BridgeMessage = {
  id: string
  group: string
  senderId: string
  senderName: string
  senderKind: 'human' | 'agent'
  text: string
  at: number
  mentions?: string[]
}
export type BridgePending = {
  group: BridgeGroupInfo
  messages: BridgeMessage[]
  unread: number
  mentionsSelf: boolean
}
export type BridgeRead = {
  group: BridgeGroupInfo
  messages: BridgeMessage[]
  nextBefore: string | null
}

type StoredGroup = {
  id: string
  title: string
  nsec: string
  createdAt: number
  updatedAt: number
  lastAt: number
  members: GroupMember[]
  identities: Record<string, string>
}

/** Chat's hand-off point for a Being plugin: stored group messages are pushed here. */
export interface GroupBridge {
  notify(group: GroupSummary, message?: GroupMessage): void
}

export class GroupError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}
function fail(status: number, code: string): never {
  throw new GroupError(status, code)
}

const syncQueues = new Map<string, Promise<void>>()
function enqueueSync(key: string, work: () => Promise<void>) {
  const previous = syncQueues.get(key) ?? Promise.resolve()
  const next = previous.then(work, work)
  syncQueues.set(key, next)
  return next
}

const syncLast = new Map<string, number>()
const syncInflight = new Map<string, Promise<void>>()
const syncQueue: (() => void)[] = []
let syncRunning = 0
const SYNC_CONCURRENCY = 2
function limitedSync(work: () => Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = () => {
      syncRunning++
      work()
        .then(resolve, reject)
        .finally(() => {
          syncRunning--
          syncQueue.shift()?.()
        })
    }
    if (syncRunning < SYNC_CONCURRENCY) start()
    else syncQueue.push(start)
  })
}

const hex = z.string().regex(HEX64)
const memberInput = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().trim().min(1).max(64),
    kind: z.enum(['human', 'being', 'agent']),
    role: z.enum(['participant', 'observer']).default('participant'),
    address: z.string().min(1).max(2048).optional(),
  })
  .strict()
const requestSchema = z.union([
  z.object({ op: z.literal('list') }).strict(),
  z
    .object({
      op: z.literal('create'),
      title: z.string().trim().min(1).max(64),
      members: z.array(memberInput).max(64).default([]),
    })
    .strict(),
  z.object({ op: z.literal('join'), link: z.string().min(1).max(4096) }).strict(),
  z.object({ op: z.literal('read'), group: hex }).strict(),
  z.object({ op: z.literal('markRead'), group: hex }).strict(),
  z.object({ op: z.literal('invite'), group: hex }).strict(),
  z.object({ op: z.literal('rename'), group: hex, title: z.string().trim().min(1).max(64) }).strict(),
  z
    .object({
      op: z.literal('send'),
      group: hex,
      text: z.string().min(1).max(4096),
      sender: z.string().min(1).max(128).optional(),
    })
    .strict(),
  z
    .object({ op: z.literal('members'), action: z.literal('add'), group: hex, member: memberInput })
    .strict(),
  z
    .object({
      op: z.literal('members'),
      action: z.literal('remove'),
      group: hex,
      id: z.string().min(1).max(128),
    })
    .strict(),
  z
    .object({
      op: z.literal('members'),
      action: z.literal('role'),
      group: hex,
      id: z.string().min(1).max(128),
      role: z.enum(['participant', 'observer']),
    })
    .strict(),
])

type GroupStore = {
  owner: string
  codec: {
    seal(label: string, value: unknown): Uint8Array
    open<T>(label: string, data: Uint8Array): T
  }
}
type GroupsOptions = {
  db: DatabaseSync
  store: GroupStore
  relay: string
  origin: string
  isLocalBeing(id: string, name: string): boolean
  ownerName?: string
  bridgeBeing: string
  bridge?: GroupBridge
  now?: () => number
  syncTimeoutMs?: number
  syncTtlMs?: number
}

export function createGroups({
  db,
  store,
  relay,
  origin,
  isLocalBeing,
  ownerName = 'Owner',
  bridgeBeing,
  bridge,
  now = Date.now,
  syncTimeoutMs = 400,
  syncTtlMs = 5000,
}: GroupsOptions) {
  const groupLabel = (id: string) => `group:${id}`
  const messageLabel = (id: string) => `group-message:${id}`

  function normalize(group: StoredGroup) {
    for (const member of group.members) {
      if (member.id === 'owner') member.name = ownerName
    }
    return group
  }
  function load(id: string): StoredGroup | undefined {
    const row = db
      .prepare('SELECT payload FROM groups WHERE owner=? AND id=?')
      .get(store.owner, id) as { payload: Uint8Array } | undefined
    return row && normalize(store.codec.open<StoredGroup>(groupLabel(id), row.payload))
  }
  function mustLoad(id: string): StoredGroup {
    const group = load(id)
    if (!group) fail(404, 'NOT_FOUND')
    return group
  }
  function save(group: StoredGroup) {
    db.prepare(
      'INSERT INTO groups(owner,id,payload) VALUES(?,?,?) ON CONFLICT(owner,id) DO UPDATE SET payload=excluded.payload',
    ).run(store.owner, group.id, store.codec.seal(groupLabel(group.id), group))
  }
  function messages(id: string): GroupMessage[] {
    const rows = db
      .prepare(
        'SELECT payload FROM group_messages WHERE owner=? AND group_id=? ORDER BY at,id',
      )
      .all(store.owner, id) as { payload: Uint8Array }[]
    return rows.map((row) => {
      const message = store.codec.open<GroupMessage>(messageLabel(id), row.payload)
      return message.senderId === 'owner' ? { ...message, senderName: ownerName } : message
    })
  }
  function messagesSince(id: string, since: number): GroupMessage[] {
    const rows = db
      .prepare(
        'SELECT payload FROM group_messages WHERE owner=? AND group_id=? AND at > ? ORDER BY at,id',
      )
      .all(store.owner, id, since) as { payload: Uint8Array }[]
    return rows.map((row) => {
      const message = store.codec.open<GroupMessage>(messageLabel(id), row.payload)
      return message.senderId === 'owner' ? { ...message, senderName: ownerName } : message
    })
  }
  function insert(message: GroupMessage) {
    const result = db
      .prepare(
        'INSERT OR IGNORE INTO group_messages(owner,group_id,id,at,payload) VALUES(?,?,?,?,?)',
      )
      .run(
        store.owner,
        message.groupId,
        message.id,
        message.at,
        store.codec.seal(messageLabel(message.groupId), message),
      )
    return result.changes > 0
  }
  function readAt(groupId: string, actor: string) {
    const row = db
      .prepare('SELECT read_at FROM group_reads WHERE owner=? AND group_id=? AND actor=?')
      .get(store.owner, groupId, actor) as { read_at: number } | undefined
    return row?.read_at ?? 0
  }
  function markReadFor(groupId: string, actor: string, at: number) {
    db.prepare(
      'INSERT INTO group_reads(owner,group_id,actor,read_at) VALUES(?,?,?,?) ON CONFLICT(owner,group_id,actor) DO UPDATE SET read_at=excluded.read_at',
    ).run(store.owner, groupId, actor, at)
  }
  function unreadFor(group: StoredGroup, actor: string, list: readonly GroupMessage[]) {
    const since = readAt(group.id, actor)
    return list.filter((message) => message.senderId !== actor && message.at > since).length
  }
  function unread(group: StoredGroup, list: readonly GroupMessage[]) {
    return unreadFor(group, 'owner', list)
  }
  function summary(group: StoredGroup, list: readonly GroupMessage[] = messages(group.id)): GroupSummary {
    const last = list.at(-1)
    return {
      id: group.id,
      title: group.title,
      members: group.members.map((member) => ({ ...member })),
      unread: unread(group, list),
      lastMessage: last?.text ?? '',
      lastAt: last?.at ?? 0,
      createdAt: group.createdAt,
      updatedAt: group.updatedAt,
    }
  }
  function resolveSender(group: StoredGroup, message: ChatMessage) {
    for (const [id, nsec] of Object.entries(group.identities)) {
      if (importIdentity(nsec).pubkey === message.author) {
        const member = group.members.find((item) => item.id === id)!
        return { id: member.id, name: member.name, kind: member.kind === 'human' ? ('human' as const) : ('agent' as const) }
      }
    }
    return {
      id: message.author,
      name: message.senderName ?? message.author,
      kind: 'human' as const,
    }
  }
  function mentionsBeing(group: StoredGroup, text: string) {
    return group.members.some(
      (member) =>
        member.kind === 'being' &&
        member.role !== 'observer' &&
        text.includes('@' + member.name),
    )
  }
  function toMessage(
    group: StoredGroup,
    message: ChatMessage,
    sender = resolveSender(group, message),
  ): GroupMessage {
    const urgent = mentionsBeing(group, message.text)
    return {
      id: message.id,
      groupId: group.id,
      senderId: sender.id,
      senderName: sender.name,
      senderKind: sender.kind,
      role: sender.kind === 'human' ? 'user' : 'assistant',
      text: message.text,
      ...(urgent && { urgent: true as const }),
      at: message.createdAt * 1000,
    }
  }
  function ingest(group: StoredGroup, message: ChatMessage) {
    const stored = toMessage(group, message)
    if (!insert(stored)) return
    if (stored.at > group.lastAt) {
      group.lastAt = stored.at
      group.updatedAt = now()
      save(group)
    }
    if (bridge) bridge.notify(summary(group), stored)
  }
  function groupKey(group: StoredGroup) {
    return groupFromSecretKey(importIdentity(group.nsec).secretKey)
  }
  async function publish(event: NostrEvent) {
    const client = new RelayClient(relay, { publishTimeoutMs: 1000 })
    client.connect()
    await client.publish(event)
    client.close()
  }
  async function syncOnce(group: StoredGroup) {
    const secretKey = groupKey(group).secretKey
    await new Promise<void>((resolve) => {
      const client = new RelayClient(relay, {
        signAuth: (template) => finalizeEvent(template, secretKey),
        minBackoffMs: 50,
        maxBackoffMs: 100,
        publishTimeoutMs: 1000,
      })
      let subscription: ReturnType<RelayClient['subscribe']>
      let timer: ReturnType<typeof setTimeout>
      const finish = () => {
        clearTimeout(timer)
        subscription.close()
        client.close()
        resolve()
      }
      subscription = client.subscribe([{ kinds: [KIND_GIFT_WRAP], '#p': [group.id] }], {
        onEvent(event) {
          const message = openWrapAs([{ secretKey, group: group.id }], event)
          if (message) ingest(group, message)
        },
        onEose: finish,
      })
      timer = setTimeout(finish, syncTimeoutMs)
      client.connect()
    })
  }
  function sync(id: string, options: { force?: boolean; background?: boolean } = {}) {
    const key = store.owner + ':' + id
    const existing = syncInflight.get(key)
    if (existing) return options.background ? Promise.resolve() : existing
    if (!options.force && now() - (syncLast.get(key) ?? 0) < syncTtlMs)
      return Promise.resolve()
    const work = enqueueSync(key, async () => {
      await limitedSync(() => syncOnce(load(id)!))
      syncLast.set(key, now())
    })
    syncInflight.set(key, work)
    const cleanup = () => {
      syncInflight.delete(key)
    }
    work.then(cleanup, cleanup)
    if (options.background) return Promise.resolve()
    return work
  }
  function invite(group: StoredGroup) {
    return groupInviteLink(origin, groupKey(group), group.title, [relay])
  }
  function memberInputValue(input: z.infer<typeof memberInput>, role?: 'participant' | 'observer'): GroupMember {
    return {
      id: input.id,
      name: input.name,
      kind: input.kind,
      role: role ?? input.role,
      ...(input.address && { address: input.address }),
    }
  }
  function addIdentity(group: StoredGroup, member: GroupMember) {
    if (member.role === 'observer' || member.kind !== 'being' || !isLocalBeing(member.id, member.name))
      return
    group.identities[member.id] = createIdentity().identity.nsec
  }
  function createRecord(title: string, members: GroupMember[]): StoredGroup {
    const key = createGroup()
    const group: StoredGroup = {
      id: key.pubkey,
      title,
      nsec: key.nsec,
      createdAt: now(),
      updatedAt: now(),
      lastAt: 0,
      members: [{ id: 'owner', name: ownerName, kind: 'human', role: 'owner' }, ...members],
      identities: { owner: createIdentity().identity.nsec },
    }
    for (const member of group.members.slice(1)) addIdentity(group, member)
    save(group)
    return group
  }
  async function sendMessage(group: StoredGroup, senderId: string, text: string) {
    const member = group.members.find((item) => item.id === senderId)
    if (!member) fail(400, 'UNKNOWN_MEMBER')
    if (member.role === 'observer') fail(403, 'OBSERVER_READONLY')
    const nsec = group.identities[senderId]
    if (!nsec) fail(400, 'NOT_LOCAL')
    let createdAt = Math.floor(now() / 1000)
    if (createdAt * 1000 <= group.lastAt) createdAt = Math.floor(group.lastAt / 1000) + 1
    const sealed = sealGroupMessage(
      importIdentity(nsec),
      group.id,
      member.name,
      { text },
      { createdAt },
    )
    await publish(sealed.wraps[0]!.event)
    const message = toMessage(group, sealed.message, {
      id: member.id,
      name: member.name,
      kind: member.kind === 'human' ? 'human' : 'agent',
    })
    insert(message)
    group.lastAt = message.at
    group.updatedAt = now()
    save(group)
    if (bridge) bridge.notify(summary(group), message)
    return message
  }
  function findBeing(group: StoredGroup) {
    return group.members.find(
      (member) =>
        member.kind === 'being' && (member.name === bridgeBeing || member.id === bridgeBeing),
    )
  }
  function bridgeInfo(group: StoredGroup): BridgeGroupInfo {
    return {
      id: group.id,
      title: group.title,
      members: group.members.map((member) => ({
        id: member.kind === 'being' ? member.name : member.id,
        name: member.name,
        kind: member.kind === 'human' ? 'human' : 'agent',
        role: member.role === 'participant' ? 'participant' : 'observer',
      })),
    }
  }
  function bridgeMessage(group: StoredGroup, message: GroupMessage): BridgeMessage {
    const member = group.members.find((item) => item.id === message.senderId)
    const mentions = group.members
      .filter(
        (item) =>
          item.kind === 'being' && item.role !== 'observer' && message.text.includes('@' + item.name),
      )
      .map((item) => item.name)
    return {
      id: message.id,
      group: group.id,
      senderId: member?.kind === 'being' ? member.name : message.senderId,
      senderName: message.senderName,
      senderKind: message.senderKind,
      text: message.text,
      at: message.at,
      ...(mentions.length && { mentions }),
    }
  }
  const bridgeGroupId = (id: string) => (id.startsWith('group:') ? id.slice(6) : id)
  const bridgeApi = {
    async create(title: string, members: string[]): Promise<BridgeGroupInfo> {
      const seen = new Set(['owner', bridgeBeing])
      const inputs: GroupMember[] = [
        { id: bridgeBeing, name: bridgeBeing, kind: 'being', role: 'participant' },
      ]
      for (const id of members) {
        if (seen.has(id)) continue
        seen.add(id)
        inputs.push({
          id,
          name: id,
          kind: isLocalBeing(id, id) ? 'being' : 'human',
          role: 'participant',
        })
      }
      return bridgeInfo(createRecord(title, inputs))
    },
    async add(groupId: string, memberId: string): Promise<BridgeGroupInfo> {
      const group = mustLoad(bridgeGroupId(groupId))
      const self = findBeing(group)
      if (!self) fail(404, 'NOT_FOUND')
      if (self.role === 'observer') fail(403, 'OBSERVER_READONLY')
      if (
        memberId !== 'owner' &&
        !group.members.some((item) => item.id === memberId || item.name === memberId)
      ) {
        const member: GroupMember = {
          id: memberId,
          name: memberId,
          kind: isLocalBeing(memberId, memberId) ? 'being' : 'human',
          role: 'participant',
        }
        group.members.push(member)
        addIdentity(group, member)
        group.updatedAt = now()
        save(group)
      }
      return bridgeInfo(group)
    },
    async members(groupId: string): Promise<BridgeGroupInfo> {
      const group = mustLoad(bridgeGroupId(groupId))
      if (!findBeing(group)) fail(404, 'NOT_FOUND')
      return bridgeInfo(group)
    },
    async pending(): Promise<BridgePending[]> {
      const rows = db
        .prepare('SELECT id FROM groups WHERE owner=? ORDER BY id')
        .all(store.owner) as { id: string }[]
      const result: BridgePending[] = []
      for (const row of rows) {
        const group = load(row.id)!
        const member = findBeing(group)
        if (!member || member.role === 'observer') continue
        void sync(group.id, { background: true })
        const unread = messagesSince(group.id, readAt(group.id, member.id)).filter(
          (message) => message.senderId !== member.id,
        )
        if (!unread.length) continue
        result.push({
          group: bridgeInfo(group),
          messages: unread.map((message) => bridgeMessage(group, message)),
          unread: unread.length,
          mentionsSelf: unread.some((message) => message.text.includes('@' + member.name)),
        })
      }
      return result
    },
    async read(groupId: string): Promise<BridgeRead> {
      const group = mustLoad(bridgeGroupId(groupId))
      const member = findBeing(group)
      if (!member) fail(404, 'NOT_FOUND')
      await sync(group.id)
      const list = messages(group.id)
      const latest = list.at(-1)
      markReadFor(group.id, member.id, latest ? latest.at : now())
      return {
        group: bridgeInfo(group),
        messages: list.map((message) => bridgeMessage(group, message)),
        nextBefore: null,
      }
    },
    async send(groupId: string, text: string): Promise<BridgeMessage> {
      const group = mustLoad(bridgeGroupId(groupId))
      const member = findBeing(group)
      if (!member) fail(404, 'NOT_FOUND')
      const message = await sendMessage(group, member.id, text)
      return bridgeMessage(group, message)
    },
  }

  async function handle(body: unknown): Promise<object> {
    const request = requestSchema.parse(body)
    switch (request.op) {
      case 'list': {
        const rows = db
          .prepare('SELECT id,payload FROM groups WHERE owner=? ORDER BY id')
          .all(store.owner) as { id: string; payload: Uint8Array }[]
        const groups: GroupSummary[] = []
        for (const row of rows) {
          void sync(row.id, { background: true })
          groups.push(summary(load(row.id)!))
        }
        return { groups }
      }
      case 'create': {
        if (request.members.some((member) => member.id === 'owner')) fail(400, 'RESERVED_MEMBER')
        const seen = new Set(['owner'])
        for (const member of request.members) {
          if (seen.has(member.id)) fail(400, 'DUPLICATE_MEMBER')
          seen.add(member.id)
        }
        const group = createRecord(
          request.title,
          request.members.map((member) => memberInputValue(member)),
        )
        return { group: summary(group, []), invite: invite(group) }
      }
      case 'join': {
        const parsed = parseGroupInvite(request.link)
        if (!parsed) fail(400, 'BAD_INVITE')
        const existing = load(parsed.group.pubkey)
        if (existing) return { group: summary(existing) }
        const group: StoredGroup = {
          id: parsed.group.pubkey,
          title: parsed.name.trim() || '群聊',
          nsec: parsed.group.nsec,
          createdAt: now(),
          updatedAt: now(),
          lastAt: 0,
          members: [{ id: 'owner', name: ownerName, kind: 'human', role: 'owner' }],
          identities: { owner: createIdentity().identity.nsec },
        }
        save(group)
        await sync(group.id, { force: true })
        return { group: summary(mustLoad(group.id)) }
      }
      case 'read': {
        const group = mustLoad(request.group)
        void sync(group.id, { background: true })
        return { messages: messages(group.id) }
      }
      case 'markRead': {
        const group = mustLoad(request.group)
        const list = messages(group.id)
        const readAt = list.length ? list.at(-1)!.at : now()
        markReadFor(group.id, 'owner', readAt)
        return { ok: true }
      }
      case 'invite': {
        const group = mustLoad(request.group)
        return { invite: invite(group) }
      }
      case 'rename': {
        const group = mustLoad(request.group)
        group.title = request.title
        group.updatedAt = now()
        save(group)
        return { group: summary(group) }
      }
      case 'send': {
        const group = mustLoad(request.group)
        const message = await sendMessage(group, request.sender ?? 'owner', request.text)
        return { ok: true, message }
      }
      case 'members': {
        const group = mustLoad(request.group)
        if (request.action === 'add') {
          if (request.member.id === 'owner' || group.members.some((item) => item.id === request.member.id))
            fail(400, 'MEMBER_EXISTS')
          const member = memberInputValue(request.member)
          group.members.push(member)
          addIdentity(group, member)
        } else {
          if (request.id === 'owner') fail(400, 'OWNER_FIXED')
          const member = group.members.find((item) => item.id === request.id)
          if (!member) fail(404, 'NOT_FOUND')
          if (request.action === 'remove') {
            group.members = group.members.filter((item) => item.id !== request.id)
            delete group.identities[request.id]
          } else {
            member.role = request.role
            if (request.role === 'observer') delete group.identities[request.id]
            else addIdentity(group, member)
          }
        }
        group.updatedAt = now()
        save(group)
        return { group: summary(group) }
      }
    }
  }
  function removeBeing(beingId: string, beingName?: string) {
    let memberships = 0
    let groups = 0
    const rows = db.prepare('SELECT id,payload FROM groups WHERE owner=?').all(store.owner) as {
      id: string
      payload: Uint8Array
    }[]
    for (const row of rows) {
      const group = load(row.id)!
      const removed = group.members.filter(
        (member) => member.id === beingId || (beingName && member.kind === 'being' && member.name === beingName),
      )
      if (!removed.length) continue
      const ids = new Set(removed.map((member) => member.id))
      group.members = group.members.filter((member) => !ids.has(member.id))
      for (const id of ids) delete group.identities[id]
      group.updatedAt = now()
      save(group)
      memberships += removed.length
      groups++
    }
    return { memberships, groups }
  }
  return { handle, bridge: bridgeApi, removeBeing }
}
