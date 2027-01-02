import { HEX64 } from '../packages/core/src/index'
import { ImagePartSchema, type ImagePart } from '../packages/schema/src/message'
import { SessionSummarySchema, type SessionMessage, type SessionSummary } from '../packages/schema/src/index'
import { randomUUID } from 'node:crypto'
import {
  openLibrary,
  type Connection,
  type ChannelSync,
  type runtimeClient,
} from '@kinyo/being/client'
import { executionTrace } from './agent-host/execution-trace'
import { liveProjection } from './cards/live'
import { cards } from './cards/catalog'
import { redactor } from '../apps/bridge/src/recording'
import { join } from 'node:path'
import { homedir } from 'node:os'

import {
  changeOrganization,
  localPeers,
  maySendToReport,
  organization,
  organizationTools,
} from './organization'
import { atomic } from './atomic'
import { createBoards } from './cards/boards'
import { openAgentStore, type AgentProfile, type Profile } from './agent-store'
import { changeBook, connectOptions, contactBook, publicBook } from './contacts'
import { transcripts } from './conversation/transcripts'
import {
  createImages,
  ImageError,
  readImageBody,
  validateImageHeaders,
  MAX_IMAGE_PARTS,
  type ImageAttachment,
} from './images'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename, dirname } from 'node:path'
import { createBridge, readBody, reply, uuid } from '../apps/bridge/src/index'
import type { StreamEvent } from '../apps/bridge/src/recording'
import { personalPlugins } from './plugins'
import { createGroups, GroupError, type GroupBridge, type GroupSummary } from './groups'
import { groupBridgeSecret } from './group-bridge'
import {
  localSessionId,
  normalizeRuntimeMessages,
  normalizeRuntimeSessions,
  parseSessionId,
  runtimeSessionId,
  runtimeSessionSource,
  type SessionRuntime,
} from './sessions'
import { a2aTarget, archiveA2A, archivedA2A, removeArchivedA2A, restoreA2A } from './subsessions'

type Binding = {
  readonly owner: string
  pair?(owner: string, ticket: string): void
}
type Launch = { host: string; port: number; origin: string; db: string; relay?: string }
export type PersonalOptions = {
  managedChannels?: boolean
  localRelay?: boolean
  runtime?: ReturnType<typeof runtimeClient>
  sessionRuntime?: SessionRuntime
  transport?: typeof fetch
  deleteNative?: (name: string) => Promise<unknown>
  maxBridges?: number
  binding?: Binding
  beingHome?: string
  env?: NodeJS.ProcessEnv
  groupBridge?: GroupBridge
  groupsSyncTtlMs?: number
}
const maxBody = 256 * 1024

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid profile')
}
function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value))
  check(Object.keys(value).every((key) => keys.includes(key)))
}
function text(value: unknown, limit: number): string {
  check(typeof value === 'string' && !value.includes('\0') && value.length <= limit)
  return value
}
function agentId(value: unknown) {
  const id = text(value, 36).toLowerCase()
  check(id === 'default' || uuid(id))
  return id
}

function parseAgent(value: unknown): AgentProfile {
  fields(value, ['id', 'name', 'gender', 'persona'])
  const name = text(value.name, 40).trim()
  check(name)
  return {
    id: agentId(value.id),
    name,
    gender: text(value.gender, 20),
    persona: text(value.persona, 2000),
  }
}
function isLocalBeing(profile: Profile, id: string, name: string) {
  return profile.agents.some((agent) => agent.id === id || agent.name === name)
}
function lookup(profile: Profile, id: string) {
  return profile.agents.find((agent) => agent.id === id)
}

function change(profile: Profile, action: string, input: Record<string, unknown>): Profile {
  if (action === 'agents') {
    fields(input, ['op', 'agent'])
    const next = parseAgent(input.agent)
    check(
      input.op === 'create' &&
        next.id !== 'default' &&
        !profile.agents.some((v) => v.id === next.id || v.name === next.name),
    )
    return { ...profile, agents: [...profile.agents, next] }
  }
  fields(input, ['owner'])
  return profile
}

type BrowserStore = ReturnType<ReturnType<typeof openAgentStore>['browser']>

function historyRequest(input: Record<string, unknown>) {
  const { op, before, session } = input
  const agent = agentId(input.agent)
  check(op === 'list' || op === 'delete' || op === 'read')
  if (op === 'delete') fields(input, ['agent', 'op', 'session'])
  else {
    fields(input, op === 'list' ? ['agent', 'op', 'before'] : ['agent', 'op', 'before', 'session'])
    check(before === undefined || (Number.isSafeInteger(before) && Number(before) > 0))
  }
  if (op === 'list') return { op, agent, before: before as number | undefined } as const
  check(uuid(session))
  return { op, agent, session, before: before as number | undefined } as const
}

type Entry = {
  owner: string
  id: string
  bridge: ReturnType<typeof createBridge>
  live: Set<ServerResponse>
  personName: string
  person: ReturnType<ReturnType<typeof openLibrary>['open']>
  linking?: Promise<void>
  connection?: Connection
}
export function createPersonal(
  launch: Launch,
  {
    runtime,
    sessionRuntime,
    managedChannels,
    localRelay,
    transport = fetch,
    deleteNative,
    maxBridges = 64,
    binding,
    beingHome = homedir(),
    env = process.env,
    groupBridge,
    groupsSyncTtlMs,
  }: PersonalOptions,
) {
  const address = new URL(launch.origin)
  if (
    launch.host !== '127.0.0.1' ||
    !['127.0.0.1', 'localhost'].includes(address.hostname) ||
    (launch.port !== 0 &&
      launch.port !== Number(address.port || (address.protocol === 'https:' ? 443 : 80)))
  )
    throw Error('FRIDAY_PERSONAL requires a dedicated loopback origin')
  if (/^agent\.db(?:-wal|-shm|-journal)?$/i.test(basename(launch.db)))
    throw Error('FRIDAY_PERSONAL requires separate relay and Agent databases')
  const database = openAgentStore(dirname(launch.db))
  const groupSecret = groupBridgeSecret(dirname(launch.db))
  let browserToken: string | undefined
  const images = createImages(database.db, dirname(launch.db))
  images.cleanup()
  const toolsFor = organizationTools(database.db)
  let native: ReturnType<typeof openLibrary> | undefined
  const library = () => (native ??= openLibrary(beingHome, env))
  const boards = createBoards(
    database.db,
    (store, id, session, create) => {
      const known = lookup((store as BrowserStore).load(), id)!
      const native = library()
        .list()
        .find((being) => being.name === known.name)
      const identity = { ...known, ...native }
      // Opening a Being creates it, so a page that only looks must not.
      if (!native && !create) return { identity }
      return { identity, insight: library().open(identity).inspect(session) }
    },
    cards,
  )
  const sessionSource = sessionRuntime ?? (runtime ? runtimeSessionSource(runtime) : undefined)
  const traces = executionTrace(join(beingHome, '.friday', 'being', 'execution.sqlite'))
  const cache = new Map<string, Entry>()
  const retiring = new Set<Promise<void>>()

  function archive(store: BrowserStore, id: string) {
    return transcripts(database.db, store.owner, id, store.codec, {
      claim: (session, messageId, parts) => {
        const ids = parts.map((part) => (part as ImagePart).id)
        images.claim(store.owner, ids, { agent: id, session, messageId })
      },
      remove: (session) => images.removeSession(store.owner, id, session),
    })
  }
  function parseRunParts(value: unknown): ImagePart[] | undefined {
    if (value === undefined) return undefined
    check(Array.isArray(value) && value.length > 0 && value.length <= MAX_IMAGE_PARTS)
    return value.map((part) => {
      const parsed = ImagePartSchema.safeParse(part)
      check(parsed.success)
      return parsed.data
    })
  }
  async function uploadImage(req: IncomingMessage, res: ServerResponse, token: string) {
    const store = database.browser(token)
    if (!paired(store.owner)) return reply(res, 403, { error: 'UNPAIRED' })
    try {
      const info = validateImageHeaders(req.headers, req.headers['content-type'])
      const data = await readImageBody(req)
      if (!data) return reply(res, 413, { error: 'TOO_LARGE' })
      return reply(res, 201, images.save(store.owner, data, info))
    } catch (error) {
      const failure = error as ImageError
      return reply(res, failure.status, { error: failure.code })
    }
  }
  function downloadImage(res: ServerResponse, token: string, id: string) {
    const store = database.browser(token)
    if (!paired(store.owner)) return reply(res, 403, { error: 'UNPAIRED' })
    const image = images.get(store.owner, id)
    if (!image) return reply(res, 404, { error: 'NOT_FOUND' })
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': image.size })
    res.end(image.data)
  }
  async function claimImages(req: IncomingMessage, res: ServerResponse, token: string) {
    const store = database.browser(token)
    if (!paired(store.owner)) return reply(res, 403, { error: 'UNPAIRED' })
    let body: Record<string, unknown>
    try {
      body = (await readBody(req, 4096))!
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    const ids = body.ids
    if (
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > MAX_IMAGE_PARTS ||
      ids.some((id) => typeof id !== 'string')
    )
      return reply(res, 400, { error: 'BAD_REQUEST' })
    return reply(res, 200, {
      claimed: images.claim(store.owner, ids as string[], {
        agent: 'direct',
        session: 'direct',
        messageId: 'direct',
      }),
    })
  }
  function sessionSummary(
    store: BrowserStore,
    agent: AgentProfile,
    session: string,
    item: { title: string; preview: string; updatedAt: number },
  ): SessionSummary {
    const busy = cache.get(store.owner + ':' + agent.id)?.bridge.busySession(session)
    return SessionSummarySchema.parse({
      id: localSessionId(agent.id, session),
      kind: 'human',
      title: item.title,
      participants: [
        { kind: 'human', id: 'self', principalId: 'self', name: '我' },
        { kind: 'agent', id: agent.id, principalId: 'self', name: agent.name },
      ],
      members: [
        { actorId: 'self', role: 'participant' },
        { actorId: agent.id, role: 'participant' },
      ],
      lastMessage: item.preview,
      unread: 0,
      status: busy ? 'running' : 'idle',
    })
  }

  function a2aConversationKey(summary: SessionSummary) {
    return (
      summary.participants
        .map((actor) => `${actor.kind}:${actor.name}`)
        .sort()
        .join('\0') +
      '\0' +
      summary.title
    )
  }
  function mergeA2A(current: SessionSummary, next: SessionSummary): SessionSummary {
    const participants = [...current.participants]
    for (const actor of next.participants)
      if (
        !participants.some(
          (item) =>
            item.kind === actor.kind && (item.name === actor.name || item.id === actor.id),
        )
      )
        participants.push(actor)
    const participantIds = new Set(participants.map((actor) => actor.id))
    const members = [...current.members]
    for (const member of next.members)
      if (
        participantIds.has(member.actorId) &&
        !members.some((item) => item.actorId === member.actorId)
      )
        members.push(member)
    const rank = { idle: 0, stopped: 1, running: 2 } as const
    return {
      ...current,
      title: current.title,
      ...(current.goal || next.goal ? { goal: current.goal || next.goal } : {}),
      participants,
      members,
      lastMessage: next.lastMessage || current.lastMessage,
      unread: Math.max(current.unread, next.unread),
      status: rank[next.status] > rank[current.status] ? next.status : current.status,
    }
  }

  async function sessions(
    res: ServerResponse,
    store: BrowserStore,
    profile: Profile,
    body: Record<string, unknown>,
    token: string,
  ) {
    const localActors = new Map<string, { id: string; name: string }>()
    for (const agent of profile.agents)
      localActors.set(agent.id, { id: agent.id, name: agent.name })
    const members = database.db
      .prepare(
        "SELECT id,name,address FROM organization_members WHERE owner=? AND kind='being' AND address LIKE 'being:%'",
      )
      .all(store.owner) as { id: string; name: string; address: string }[]
    for (const member of members) {
      const entry = { id: member.id, name: member.name }
      localActors.set(member.id, entry)
      localActors.set(member.name, entry)
      localActors.set(member.address, entry)
      localActors.set(member.address.slice('being:'.length), entry)
    }
    const canonicalActor = (actor: SessionSummary['participants'][number]) => {
      if (actor.kind !== 'agent') return actor
      const raw = actor.name.startsWith('being:') ? actor.name.slice('being:'.length) : actor.name
      const hit = localActors.get(actor.name) ?? localActors.get(actor.id) ?? localActors.get(raw)
      return hit ? { ...actor, id: hit.id, name: hit.name, principalId: hit.id } : actor
    }
    const canonicalSummary = (summary: SessionSummary): SessionSummary =>
      summary.kind === 'a2a'
        ? { ...summary, participants: summary.participants.map(canonicalActor) }
        : summary
    const op = body.op
    let parsed: {
      op: 'list' | 'read' | 'stop' | 'interject' | 'rename' | 'archive' | 'unarchive' | 'archived'
      session?: string
      text?: string
      title?: string
      to?: string
    }
    try {
      if (op === 'list' || op === 'archived') {
        fields(body, ['op'])
        parsed = { op }
      } else if (op === 'read' || op === 'stop' || op === 'archive' || op === 'unarchive') {
        fields(body, ['op', 'session'])
        parsed = { op, session: typeof body.session === 'string' ? body.session : '' }
        if (!parsed.session) throw Error()
      } else if (op === 'interject') {
        fields(body, ['op', 'session', 'text', 'to'])
        parsed = {
          op,
          session: typeof body.session === 'string' ? body.session : '',
          text: typeof body.text === 'string' ? body.text : '',
          ...(typeof body.to === 'string' && body.to && { to: body.to }),
        }
        if (
          !parsed.session ||
          !parsed.text!.trim() ||
          parsed.text!.length > 4096 ||
          (body.to !== undefined && (typeof body.to !== 'string' || !body.to || body.to.length > 128))
        )
          throw Error()
      } else if (op === 'rename') {
        fields(body, ['op', 'session', 'title'])
        const title = typeof body.title === 'string' ? body.title.trim() : ''
        parsed = {
          op,
          session: typeof body.session === 'string' ? body.session : '',
          title,
        }
        if (!parsed.session || !title || title.length > 80) throw Error()
      } else throw Error()
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if (parsed.op === 'archive' || parsed.op === 'unarchive') {
      if (!a2aTarget(parsed.session!)) return reply(res, 400, { error: 'NOT_A2A' })
      if (parsed.op === 'archive') archiveA2A(database.db, store.owner, parsed.session!)
      else restoreA2A(database.db, store.owner, parsed.session!)
      return reply(res, 200, { ok: true })
    }
    if (parsed.op === 'archived') {
      const archived = archivedA2A(database.db, store.owner)
      const wanted = new Set(archived.map(({ session }) => session))
      const archivedBySession = new Map<string, string>()
      for (const id of wanted) {
        const parsed = parseSessionId(id)
        if (parsed?.source === 'a2a') archivedBySession.set(parsed.session, id)
      }
      const seen = new Map<string, number>()
      const archivedKeys = new Map<string, string>()
      const items: SessionSummary[] = []
      if (sessionSource) {
        for (const agent of profile.agents) {
          let listed: unknown
          try {
            listed = await sessionSource.list(agent.name)
          } catch {
            continue
          }
          for (const { session, summary: rawSummary } of normalizeRuntimeSessions(listed, agent.name)) {
            const summary = canonicalSummary(rawSummary)
            if (summary.kind === 'group' || session.startsWith('group:')) continue
            const id = runtimeSessionId(agent.name, session)
            const conversation =
              summary.kind === 'a2a' ? 'conv\0' + a2aConversationKey(summary) : 'item\0' + id
            const sessionKey = 'session\0' + session
            const match =
              summary.kind === 'a2a'
                ? (archivedBySession.get(session) ??
                  archivedKeys.get(conversation) ??
                  archivedKeys.get(sessionKey))
                : wanted.has(id)
                  ? id
                  : undefined
            if (!match) continue
            if (summary.kind === 'a2a') {
              archivedKeys.set(conversation, match)
              archivedKeys.set(sessionKey, match)
            }
            const existing = seen.get(sessionKey) ?? seen.get(conversation)
            if (existing !== undefined) {
              items[existing] = { ...mergeA2A(items[existing]!, summary), id: match }
              seen.set(conversation, existing)
              seen.set(sessionKey, existing)
              continue
            }
            seen.set(conversation, items.length)
            seen.set(sessionKey, items.length)
            items.push({ ...summary, id: match })
          }
        }
      }
      return reply(res, 200, { items })
    }
    if (parsed.op === 'list') {
      const items: SessionSummary[] = []
      const local = new Set<string>()
      const archived = new Set(archivedA2A(database.db, store.owner).map(({ session }) => session))
      const archivedSessions = new Set<string>()
      for (const id of archived) {
        const parsed = parseSessionId(id)
        if (parsed?.source === 'a2a') archivedSessions.add(parsed.session)
      }
      for (const agent of profile.agents) {
        for (const item of archive(store, agent.id).list().items) {
          local.add(agent.name + '\0' + item.session)
          items.push(sessionSummary(store, agent, item.session, item))
        }
      }
      if (sessionSource) {
        const seenA2A = new Map<string, number>()
        const archivedKeys = new Set<string>()
        for (const agent of profile.agents) {
          let listed: unknown
          try {
            listed = await sessionSource.list(agent.name)
          } catch {
            continue
          }
          for (const { session, summary: rawSummary } of normalizeRuntimeSessions(listed, agent.name)) {
            const summary = canonicalSummary(rawSummary)
            if (summary.kind === 'group' || session.startsWith('group:')) continue
            if (local.has(agent.name + '\0' + session)) continue
            const id = runtimeSessionId(agent.name, session)
            if (summary.kind === 'a2a') {
              const conversation = 'conv\0' + a2aConversationKey(summary)
              const sessionKey = 'session\0' + session
              if (archived.has(id) || archivedSessions.has(session)) {
                archivedKeys.add(conversation)
                archivedKeys.add(sessionKey)
                continue
              }
              if (archivedKeys.has(conversation) || archivedKeys.has(sessionKey)) continue
              const existing = seenA2A.get(sessionKey) ?? seenA2A.get(conversation)
              if (existing !== undefined) {
                items[existing] = mergeA2A(items[existing]!, summary)
                seenA2A.set(conversation, existing)
                seenA2A.set(sessionKey, existing)
                continue
              }
              seenA2A.set(conversation, items.length)
              seenA2A.set(sessionKey, items.length)
            } else if (archived.has(id)) continue
            items.push({ ...summary, id })
          }
        }
      }
      const groupHandle = createGroups({
        db: database.db,
        store,
        relay,
        origin: launch.origin,
        isLocalBeing: isLocalBeing.bind(null, profile),
        ownerName: organization(database.db, store.owner).lookup('owner')?.name ?? 'Owner',
        bridgeBeing: env.FRIDAY_BEING_GROUP_BRIDGE_BEING || profile.agents[0]!.name,
        ...(groupsSyncTtlMs !== undefined && { syncTtlMs: groupsSyncTtlMs }),
        ...(groupBridge && { bridge: groupBridge }),
      })
      const { groups } = (await groupHandle.handle({ op: 'list' })) as { groups: GroupSummary[] }
      for (const group of groups) {
        items.push({
          id: 'group:' + group.id,
          kind: 'group',
          title: group.title,
          participants: group.members.map((member) => ({
            kind: member.kind === 'human' ? 'human' : 'agent',
            id: member.id,
            name: member.name,
            principalId: member.id,
          })),
          members: group.members.map((member) => ({
            actorId: member.id,
            role: member.role === 'observer' ? 'observer' : 'participant',
          })),
          lastMessage: group.lastMessage,
          unread: group.unread,
          status: 'idle',
        })
      }
      return reply(res, 200, { items })
    }
    const target = parseSessionId(parsed.session!)
    if (!target) return reply(res, 400, { error: 'BAD_REQUEST' })
    if (target.source === 'a2a' && target.session.startsWith('group:'))
      return reply(res, 404, { error: 'NOT_FOUND' })
    if (parsed.op === 'rename') {
      if (target.source !== 'a2a')
        return reply(res, 400, { error: 'RENAME_UNSUPPORTED' })
      const selected = profile.agents.find((agent) => agent.name === target.beingName)
      if (!selected || !sessionSource) return reply(res, 404, { error: 'NOT_FOUND' })
      if (!sessionSource.rename) return reply(res, 503, { error: 'RENAME_UNAVAILABLE' })
      try {
        const result = await sessionSource.rename(target.beingName, target.session, parsed.title!)
        if (result !== false) {
          // Keep mirror sessions of the other participant(s) aligned so the unified
          // conversation does not split into duplicates after a rename.
          let canonical: { title: string; key: string } | undefined
          try {
            const listed = await sessionSource.list(target.beingName)
            for (const { session, summary: rawSummary } of normalizeRuntimeSessions(listed, target.beingName)) {
            const summary = canonicalSummary(rawSummary)
              if (session !== target.session) continue
              canonical = { title: summary.title, key: a2aConversationKey(summary) }
              break
            }
          } catch {
            canonical = undefined
          }
          if (canonical) {
            for (const other of profile.agents) {
              if (other.name === target.beingName) continue
              try {
                const listed = await sessionSource.list(other.name)
                for (const { session, summary: rawSummary } of normalizeRuntimeSessions(listed, other.name)) {
            const summary = canonicalSummary(rawSummary)
                  if (summary.kind !== 'a2a') continue
                  if (a2aConversationKey(summary) !== canonical.key) continue
                  await sessionSource.rename(other.name, session, parsed.title!)
                }
              } catch {
                // Mirror rename is best effort; the canonical session is already renamed.
              }
            }
          }
        }
        return reply(res, 200, { ok: result !== false })
      } catch {
        return reply(res, 503, { error: 'SESSION_UNAVAILABLE' })
      }
    }
    if (target.source === 'local') {
      const selected = lookup(profile, target.agentId)
      if (!selected) return reply(res, 404, { error: 'NOT_FOUND' })
      const log = archive(store, selected.id)
      if (parsed.op === 'read') {
        const page = log.read(target.session)
        if (!page) return reply(res, 404, { error: 'NOT_FOUND' })
        const messages: SessionMessage[] = page.messages.map((message) => ({
          id: message.id,
          senderId: message.senderId,
          senderName: message.senderId === 'self' ? '我' : selected.name,
          senderKind: message.senderId === 'self' ? 'human' : 'agent',
          role: message.senderId === 'self' ? 'user' : 'assistant',
          text: message.content,
          parts: message.parts,
          at: message.createdAt * 1000,
        }))
        return reply(res, 200, { messages })
      }
      if (parsed.op === 'stop') {
        cache.get(store.owner + ':' + selected.id)?.bridge.stop(target.session)
        return reply(res, 200, { ok: true })
      }
      if (cache.get(store.owner + ':' + selected.id)?.bridge.busySession(target.session))
        return reply(res, 409, { error: 'SESSION_BUSY' })
      if (!log.read(target.session)) return reply(res, 404, { error: 'NOT_FOUND' })
      const entry = obtain(store, selected, token)
      if (!entry) return reply(res, 429, { error: 'AGENT_LIMIT' })
      const ids = {
        turnId: randomUUID(),
        userId: randomUUID(),
        messageId: randomUUID(),
        createdAt: Math.floor(Date.now() / 1000),
      }
      /* v8 ignore next -- background turn failures are recorded by the bridge itself */
      void entry.bridge.run(target.session, parsed.text!.trim(), ids).catch(() => undefined)
      return reply(res, 200, { ok: true })
    }
    const selected = profile.agents.find((agent) => agent.name === target.beingName)
    if (!selected || !sessionSource) return reply(res, 404, { error: 'NOT_FOUND' })
    try {
      if (parsed.op === 'read') {
        const value = await sessionSource.read(target.beingName, target.session)
        if (value === undefined || value === null) return reply(res, 404, { error: 'NOT_FOUND' })
        return reply(res, 200, {
          messages: normalizeRuntimeMessages(value, target.beingName),
        })
      }
      if (parsed.op === 'stop') {
        const result = await sessionSource.stop(target.beingName, target.session)
        return reply(res, 200, { ok: result !== false })
      }
      let beingName = target.beingName
      let to = parsed.to
      if (parsed.to && parsed.to !== 'owner') {
        const actor = profile.agents.find(
          (agent) => agent.id === parsed.to || agent.name === parsed.to,
        )
        if (actor) {
          beingName = actor.name
          to = actor.name
        }
      }
      const result = await sessionSource.interject(
        beingName,
        target.session,
        parsed.text!.trim(),
        to,
      )
      return reply(res, 200, { ok: result !== false })
    } catch {
      return reply(res, 503, { error: 'SESSION_UNAVAILABLE' })
    }
  }

  async function history(
    res: ServerResponse,
    store: BrowserStore,
    profile: Profile,
    body: Record<string, unknown>,
    token: string,
  ) {
    let request
    try {
      request = historyRequest(body)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    const { agent, op, before, session } = request
    const selected = lookup(profile, agent)
    if (!selected) return reply(res, 404, { error: 'NOT_FOUND' })
    const log = archive(store, agent)
    const key = store.owner + ':' + agent
    const entry = cache.get(key)
    if (op === 'list') return reply(res, 200, log.list(before))
    if (op === 'read') {
      let page = log.read(session, before)
      if (!page) return reply(res, 404, { error: 'NOT_FOUND' })
      let active = before === undefined ? entry?.bridge.active(session) : undefined
      const last = page.messages.at(-1)!
      if (runtime && !active && before === undefined && last.error === 'INTERRUPTED') {
        const task = { name: selected.name, session, id: last.turnId }
        const known = await runtime.call({ op: 'read', task, after: 0 })
        if (known) {
          const current = obtain(store, selected, token)
          if (!current) return reply(res, 429, { error: 'AGENT_LIMIT' })
          if (!current.bridge.busySession(session)) {
            const ids = {
              turnId: last.turnId,
              userId: page.messages.at(-2)!.id,
              messageId: last.id,
              createdAt: last.createdAt,
            }
            const watching = current.bridge.run(session, '', ids)
            if (known.reply) await watching
          }
          active = current.bridge.active(session)
          page = log.read(session)!
        }
      }
      if (active) {
        const pending = page.messages.find((item) => item.id === active.messageId)!
        pending.status = 'running'
        delete pending.error
      }
      return reply(res, 200, active ? { ...page, active } : page)
    }
    if (entry?.bridge.busySession(session)) return reply(res, 409, { error: 'SESSION_BUSY' })
    // Being keeps its own record of the conversation, with or without a live connection.
    // If it cannot erase that record, the transcript stays so the owner can try again.
    if (runtime) {
      if (!log.read(session)) return reply(res, 404, { error: 'NOT_FOUND' })
      await runtime.call({ op: 'forget', name: selected.name, session })
    }
    const removed = atomic(database.db, () => {
      if (!log.remove(session)) return false
      const person = entry?.person ?? library().open(selected)
      person.endSession(session)
      traces.remove(store.owner, agent, session)
      boards.remove(store, agent, session)
      return true
    })
    if (!removed) return reply(res, 404, { error: 'NOT_FOUND' })
    if (entry?.person.viewing(session)) {
      evict(key, entry)
      // Its contacts must not lose the Being because of a conversation on this computer.
      void connect(store, token)
    }
    return reply(res, 200, { ok: true })
  }
  function composerStatus(res: ServerResponse, profile: Profile, body: Record<string, unknown>) {
    let id
    const { session } = body
    try {
      fields(body, ['agent', 'session'])
      id = agentId(body.agent)
      check(session === undefined || uuid(session))
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    const selected = lookup(profile, id)
    if (!selected) return reply(res, 404, { error: 'NOT_FOUND' })
    const lib = library()
    const identity = lib.list().find(({ name }) => name === selected.name)
    const status = identity && lib.open(identity).composerState(session as string | undefined)
    const bodies = lib.bodies
      .list(selected.name)
      .map(({ name, type, active, available, policy }) => ({
        name,
        type,
        active,
        available,
        relationship: policy?.relationship ?? null,
      }))
    return reply(res, 200, { ...status, bodies })
  }

  // Agent owns the transfers. Chat only names a Being and one of its Bodies, then forwards
  // the owner's choice. Every answer lists all Bodies. Only the paired owner reaches this.
  function workspace(res: ServerResponse, profile: Profile, body: Record<string, unknown>) {
    let id
    try {
      fields(body, ['agent', 'body', 'relationship', 'hours'])
      id = agentId(body.agent)
      check(Object.keys(body).length === 1 || typeof body.body === 'string')
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    const selected = lookup(profile, id)
    if (!selected) return reply(res, 404, { error: 'NOT_FOUND' })
    const { bodies } = library()
    try {
      if (typeof body.body === 'string')
        bodies.transfer(selected.name, body.relationship, body.hours, body.body)
    } catch (error) {
      const reason = error instanceof Error && error.message
      if (reason === 'INVALID_LOCAL_POLICY') return reply(res, 400, { error: 'BAD_REQUEST' })
      if (reason === 'BODY_NOT_FOUND') return reply(res, 404, { error: 'NOT_FOUND' })
      throw error
    }
    return reply(res, 200, { bodies: bodies.list(selected.name) })
  }

  const relay = launch.relay ?? launch.origin.replace(/^http/, 'ws') + '/relay'
  const books = (store: BrowserStore, id: string) =>
    contactBook(database.db, store.owner, id, store.codec)
  function prepareDirectory(store: BrowserStore, profile: Profile, identity?: unknown) {
    const directory = organization(database.db, store.owner)
    const saved = directory.lookup('owner')
    let owner = saved?.address?.slice('human:'.length)
    let name = saved?.name
    if (identity !== undefined) {
      fields(identity, ['key', 'name'])
      owner = text(identity.key, 64)
      name = text(identity.name, 80).trim()
      check(HEX64.test(owner) && name)
    }
    if (!owner || !name) return
    atomic(database.db, () => {
      const members = profile.agents.map((identity) => {
        const book = books(store, identity.id)
        const current = book.load()
        const next =
          !current || (current.off && current.owner === owner)
            ? changeBook(current, { op: 'enable', owner, name })
            : current
        if (next !== current) book.save(next)
        return {
          id: identity.id,
          name: identity.name,
          kind: 'being' as const,
          address: 'being:' + publicBook(next).self,
        }
      })
      directory.adopt({ id: 'owner', name, kind: 'human', address: 'human:' + owner }, members)
    })
  }
  async function sync(store: BrowserStore, settle?: ChannelSync['settle']) {
    const profile = store.load()
    const entries = profile.agents.flatMap((identity) => {
      const book = books(store, identity.id).load()
      if (!book || book.off || !library().describe(identity.name).channels) return []
      const { mode, ...limits } = library().open(identity).restrictions
      return [
        {
          identity,
          cwd: process.cwd(),
          ...limits,
          noBody: mode === '--no-body',
          config: {
            directory: dirname(launch.db),
            owner: store.owner,
            agent: identity.id,
            book,
            ...(localRelay ? { localPath: launch.db } : { relay }),
          },
        },
      ]
    })
    return runtime!.call({ op: 'channels', scope: launch.db, owner: store.owner, entries, settle })
  }
  async function link(store: BrowserStore, key: string, entry: Entry) {
    // The previous instance must let go of its tasks and its mailbox first.
    await Promise.all(retiring)
    /* v8 ignore next -- racy guard: another request may evict this entry while retiring connections settle */
    if (cache.get(key) !== entry) return
    const book = books(store, entry.id)
    entry.connection = await entry.person.connect({
      ...connectOptions(
        book,
        book.load()!,
        relay,
        () => localPeers(database.db, store.owner, entry.id),
        (recipient) => maySendToReport(database.db, store.owner, entry.id, recipient),
        { owner: store.owner, store: images },
      ),
      ownerTools: () => extraTools(entry.personName, store.owner),
    })
  }
  /**
   * Embedded hosts without a runtime own their connections until eviction or process exit.
   */
  function connect(store: BrowserStore, token: string) {
    if (managedChannels) return
    const profile = store.load()
    return Promise.allSettled(
      profile.agents.map(async (selected) => {
        const book = books(store, selected.id).load()
        const key = store.owner + ':' + selected.id
        if (!book || book.off || !library().describe(selected.name).channels) {
          const entry = cache.get(key)
          if (entry?.connection) {
            const connection = entry.connection
            entry.connection = undefined
            await connection.close()
          }
          return
        }
        const entry = obtain(store, selected, token)
        if (entry) await (entry.linking ??= link(store, key, entry))
      }),
    )
  }
  async function contacts(
    res: ServerResponse,
    store: BrowserStore,
    profile: Profile,
    { agent: name, ...input }: Record<string, unknown>,
    token: string,
  ) {
    let id
    try {
      id = agentId(name)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    const selected = lookup(profile, id)
    if (!selected) return reply(res, 404, { error: 'NOT_FOUND' })
    const key = store.owner + ':' + id
    const book = books(store, id)
    let next
    let settled: Awaited<ReturnType<typeof sync>> | undefined
    try {
      const { op, contact, task, succeeded, text: result } = input
      if (op === 'read') fields(input, ['op'])
      else if (op === 'revoke') {
        fields(input, ['op', 'self'])
        const current = book.load()
        check(current?.off && publicBook(current).self === input.self)
        book.revoke()
        organization(database.db, store.owner).address(id, null)
        return reply(res, 200, { enabled: false })
      } else if (op === 'settle') {
        fields(input, ['op', 'contact', 'task', 'succeeded', 'text'])
        check(typeof succeeded === 'boolean')
        if (managedChannels)
          settled = await sync(store, {
            name: selected.name,
            contact: text(contact, 2048),
            task: text(task, 64),
            succeeded,
            text: text(result, 4096),
          })
        else
          await cache
            .get(key)!
            .connection!.settle(text(contact, 2048), text(task, 64), succeeded, text(result, 4096))
      } else next = changeBook(book.load(), input)
    } catch (error) {
      return (error as Error).message === 'NOT_ENABLED'
        ? reply(res, 409, { error: 'NOT_ENABLED' })
        : reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if (next) {
      book.save(next)
      organization(database.db, store.owner).address(id, 'being:' + publicBook(next).self)
      const entry = cache.get(key)
      if ((next.off || input.op === 'signer') && entry) evict(key, entry)
      await connect(store, token)
    }
    const saved = book.load()
    if (!saved) return reply(res, 200, { enabled: false })
    const connection = managedChannels
      ? (settled ?? (await sync(store))).find((item) => item.name === selected.name)
      : cache.get(key)?.connection
    const visible = publicBook(saved)
    reply(res, 200, {
      enabled: true,
      online: !!connection,
      relayReady: connection && 'relayReady' in connection ? connection.relayReady : undefined,
      ...visible,
      contacts: visible.contacts.map((c) => ({ ...c, lastDelivery: book.state.cursor(c.id) })),
      uncertain: (connection
        ? typeof connection.uncertain === 'function'
          ? connection.uncertain()
          : connection.uncertain
        : []
      ).map(({ principal, task }) => ({
        contact: principal,
        task: task.id,
        // Only plain text is accepted from contacts.
        text: task
          .history!.flatMap(({ parts }) => parts.map((part) => (part as { text: string }).text))
          .join('\n'),
      })),
    })
  }

  function board(
    res: ServerResponse,
    store: BrowserStore,
    profile: Profile,
    body: Record<string, unknown>,
  ) {
    const { agent, session, board: input } = body
    try {
      fields(body, ['agent', 'session', 'board'])
      check(session === undefined || uuid(session))
      const id = agentId(agent)
      if (!lookup(profile, id)) return reply(res, 404, { error: 'NOT_FOUND' })
      check(
        'board' in body ? boards.save(store, id, session as string | undefined, input) : session,
      )
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if ('board' in body) return reply(res, 200, { ok: true })
    // Without a board, read the Being again and answer with both boards of the conversation.
    return reply(res, 200, { boards: boards.refresh(store, agentId(agent), session as string) })
  }

  function evict(key: string, entry: Entry) {
    cache.delete(key)
    for (const res of entry.live) res.destroy()
    entry.bridge.abortAll()
    const settled = entry.bridge.drained().then(() => entry.person.drain())
    retiring.add(settled)
    void settled.finally(() => retiring.delete(settled))
  }
  function paired(owner: string) {
    const bound = binding?.owner
    // Close stale connections when a ticket changes browser ownership.
    for (const [key, entry] of cache) {
      if (entry.owner !== bound) evict(key, entry)
    }
    boards.close(bound)
    return bound === owner
  }

  function extraTools(name: string, device: string) {
    const provider = toolsFor({ name, device })
    return provider ? [provider] : []
  }

  /** Open a Being, or return nothing when all places are taken. */
  function obtain(store: BrowserStore, selected: AgentProfile, token: string) {
    const { id } = selected
    const key = store.owner + ':' + id
    let entry = cache.get(key)
    if (!entry) {
      if (cache.size >= maxBridges) {
        const idle = Array.from(cache).find(
          ([, item]) => !item.live.size && !item.linking && !item.bridge.busy(),
        )
        if (!idle) return
        evict(...idle)
      }
      const person = library().open(selected, undefined, undefined, transport)
      const bridge = createBridge({
        send: (session, message, emit, signal, ids, parts) =>
          boards.turn(store, id, session, async (note) => {
            const attachments = images.attachments(store.owner, parts as ImagePart[] | undefined)
            const redact = redactor('', token)
            const trace = traces.start(
              { owner: store.owner, codec: store.codec, agent: id, session, turnId: ids.turnId },
              redact,
            )
            const live = liveProjection(ids, redact, (value) =>
              boards.project(store, id, session, value),
            )
            const publish = (event: StreamEvent) => {
              emit(event)
              trace.event(event)
              try {
                note(event)
                live.event(event)
              } catch {
                /* Optional presentation. */
              }
            }
            try {
              trace.run()
              const task = { name: selected.name, session, id: ids.turnId }
              const submission = {
                ...task,
                message,
                identity: selected,
                device: store.owner,
                cwd: process.cwd(),
                ...person.restrictions,
                ...(attachments.length && { attachments }),
              }
              const send = person.send as (
                session: string,
                user: string,
                emit: Parameters<typeof person.send>[2],
                signal: AbortSignal,
                event?: string,
                channel?: Parameters<typeof person.send>[5],
                plugins?: Parameters<typeof person.send>[6],
                attachments?: readonly ImageAttachment[],
              ) => ReturnType<typeof person.send>
              const result =
                runtime && !message
                  ? await runtime.follow(task, publish, signal)
                  : runtime
                    ? await runtime.send(submission, publish, signal, person.channel)
                    : await send.call(
                        person,
                        session,
                        message,
                        publish,
                        signal,
                        undefined,
                        undefined,
                        extraTools(selected.name, store.owner),
                        attachments.length ? attachments : undefined,
                      )
              trace.finish(result)
              return result
            } finally {
              live.close()
            }
          }),
        history: archive(store, id),
        token,
        apiKey: '',
      })
      entry = { owner: store.owner, id, personName: selected.name, person, bridge, live: new Set() }
    }
    cache.delete(key)
    cache.set(key, entry)
    return entry
  }

  async function route(
    res: ServerResponse,
    token: string,
    id: string,
    input?: Record<string, unknown>,
    action: 'info' | 'run' | 'attach' | 'stop' = 'info',
  ) {
    const store = database.browser(token)
    if (!paired(store.owner)) return reply(res, 403, { error: 'UNPAIRED' })
    const profile = store.load()
    const selected = lookup(profile, id)
    if (!selected) return reply(res, 404, { error: 'NOT_FOUND' })
    if (action === 'attach' || action === 'stop') {
      const body = input!
      if (Object.keys(body).length !== 1 || !uuid(body.session))
        return reply(res, 400, { error: 'BAD_REQUEST' })
      const entry = cache.get(store.owner + ':' + id)
      if (action === 'stop') {
        entry?.bridge.stop(body.session)
        return reply(res, 200, { ok: true })
      }
      if (!entry?.bridge.attach(body.session, res)) return reply(res, 404, { error: 'NOT_RUNNING' })
      entry.live.add(res)
      res.once('close', () => entry.live.delete(res))
      return
    }
    let turn:
      | { session: string; message: string; requestId?: string; parts?: ImagePart[] }
      | undefined
    if (action === 'run') {
      const body = input!
      const { session, message, requestId } = body
      let parts: ImagePart[] | undefined = undefined
      try {
        fields(body, requestId !== undefined ? ['session', 'message', 'requestId', 'parts'] : ['session', 'message', 'parts'])
        parts = parseRunParts(body.parts)
      } catch {
        return reply(res, 400, { error: 'BAD_REQUEST' })
      }
      if (
        (requestId !== undefined && !uuid(requestId)) ||
        !uuid(session) ||
        typeof message !== 'string' ||
        message.length > 4096 ||
        (!message.trim() && !parts?.length)
      )
        return reply(res, 400, { error: 'BAD_REQUEST' })
      if (requestId && archive(store, id).submitted(requestId))
        return reply(res, 409, { error: 'DUPLICATE_TURN', turnId: requestId })
      turn = {
        session,
        message: message.trim() ? message : '[图片]',
        requestId,
        ...(parts && { parts }),
      }
    }

    const entry = obtain(store, selected, token)
    if (!entry) return reply(res, 429, { error: 'AGENT_LIMIT' })
    if (!turn) {
      const native =
        managedChannels && (await sync(store)).find((item) => item.name === selected.name)
      const status = library().describe(selected.name)
      return reply(res, 200, {
        name: selected.name,
        ...(status.model && { model: status.model }),
        tools: [
          ...(native ? native.tools : entry.person.tools),
          ...extraTools(selected.name, store.owner).flatMap(({ tools }) =>
            tools.map(({ name }) => name),
          ),
        ],
      })
    }
    if (entry.bridge.busy() || entry.person.busy()) return reply(res, 409, { error: 'BUSY' })
    entry.live.add(res)
    res.once('close', () => entry.live.delete(res))
    return entry.bridge.run(turn.session, turn.message, res, turn.requestId, turn.parts)
  }

  async function deleteBeing(
    res: ServerResponse,
    token: string,
    ref: string,
  ) {
    const store = database.browser(token)
    if (!paired(store.owner)) return reply(res, 403, { error: 'FORBIDDEN' })
    const profile = store.load()
    const selected = profile.agents.find((agent) => agent.id === ref || agent.name === ref)
    if (!selected) return reply(res, 404, { error: 'NOT_FOUND' })
    if (profile.agents.length <= 1) return reply(res, 409, { error: 'LAST_BEING' })
    const key = store.owner + ':' + selected.id
    const cached = cache.get(key)
    if (cached) evict(key, cached)
    await Promise.all(retiring)
    let native: unknown
    try {
      native = deleteNative
        ? await deleteNative(selected.name)
        : await library().delete(selected.name)
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error)
      if (code === 'LAST_BEING') return reply(res, 409, { error: 'LAST_BEING' })
      if (code === 'NOT_FOUND') native = { name: selected.name, deleted: true, alreadyDeleted: true }
      else return reply(res, 502, { error: 'BEING_DELETE_FAILED' })
    }
    let cleaned: Record<string, unknown>
    try {
      cleaned = atomic(database.db, () => {
        const db = database.db
        const deletedBook = books(store, selected.id).load()
        const deletedKey = deletedBook ? publicBook(deletedBook).self : undefined
        let contactReferences = 0
        if (deletedKey) {
          const others = db
            .prepare('SELECT agent FROM contact_books WHERE owner=? AND agent<>?')
            .all(store.owner, selected.id) as { agent: string }[]
          for (const row of others) {
            const bookStore = books(store, row.agent)
            const book = bookStore.load()!
            const contacts = book.contacts.filter((contact) => contact.id !== deletedKey)
            if (contacts.length === book.contacts.length) continue
            contactReferences += book.contacts.length - contacts.length
            const bodyOwners = { ...book.bodyOwners }
            for (const [body, contact] of Object.entries(bodyOwners))
              if (contact === deletedKey) delete bodyOwners[body]
            bookStore.save({ ...book, contacts, ...(book.bodyOwners && { bodyOwners }) })
          }
        }
        const contacts = Number(
          db
            .prepare('DELETE FROM contact_books WHERE owner=? AND agent=?')
            .run(store.owner, selected.id).changes,
        )
        const deliveries = Number(
          db
            .prepare('DELETE FROM deliveries WHERE owner=? AND agent=?')
            .run(store.owner, selected.id).changes,
        )
        const answered = Number(
          db
            .prepare('DELETE FROM answered WHERE owner=? AND agent=?')
            .run(store.owner, selected.id).changes,
        )
        const organizationResult = organization(db, store.owner).remove(selected.id)
        const groupsResult = createGroups({
          db,
          store,
          relay,
          origin: launch.origin,
          isLocalBeing: isLocalBeing.bind(null, profile),
          ownerName: organization(db, store.owner).lookup('owner')?.name ?? 'Owner',
          bridgeBeing:
            env.FRIDAY_BEING_GROUP_BRIDGE_BEING ||
            profile.agents.find((agent) => agent.id !== selected.id)!.name,
          ...(groupsSyncTtlMs !== undefined && { syncTtlMs: groupsSyncTtlMs }),
          ...(groupBridge && { bridge: groupBridge }),
        }).removeBeing(selected.id, selected.name)
        const archivedA2A = removeArchivedA2A(db, store.owner, selected.name)
        const boardsRemoved = boards.removeAgent(store, selected.id)
        const sessionsRemoved = archive(store, selected.id).removeAgent()
        const imagesRemoved = images.removeAgent(store.owner, selected.id)
        const agentRows = Number(
          db.prepare('DELETE FROM agents WHERE owner=? AND id=?').run(store.owner, selected.id)
            .changes,
        )
        return {
          contacts,
          contactReferences,
          deliveries,
          answered,
          organization: organizationResult,
          groups: groupsResult,
          archivedA2A,
          boards: boardsRemoved,
          sessions: sessionsRemoved,
          images: imagesRemoved,
          agents: agentRows,
        }
      })
      cleaned.traces = traces.removeAgent(store.owner, selected.id)
    } catch {
      return reply(res, 503, { error: 'CLEANUP_FAILED' })
    }
    if (managedChannels) {
      try {
        await sync(store)
      } catch {
        /* The Being is gone; a channel refresh failure must not make deletion look failed. */
      }
    }
    void connect(store, token)
    return reply(res, 200, {
      ok: true,
      deleted: { id: selected.id, name: selected.name },
      being: native,
      cleaned,
    })
  }

  function decodeBridgeHeader(value: string) {
    if (!/[^\x00-\x7f]/.test(value)) return value
    const decoded = Buffer.from(value, 'latin1').toString('utf8')
    return decoded.includes('\ufffd') ? value : decoded
  }

  function bridgeBeingFor(req: IncomingMessage, url: URL, profile: Profile) {
    const header = req.headers['x-friday-being']
    const requested =
      typeof header === 'string' ? decodeBridgeHeader(header) : url.searchParams.get('being')
    if (requested) {
      const agent = profile.agents.find(
        (item) => item.name === requested || item.id === requested,
      )
      return agent?.name
    }
    return env.FRIDAY_BEING_GROUP_BRIDGE_BEING || profile.agents[0]!.name
  }

  async function groupBridgeRoute(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.authorization !== 'Bearer ' + groupSecret)
      return reply(res, 401, { error: 'UNAUTHORIZED' })
    if (!browserToken) return reply(res, 503, { error: 'NOT_READY' })
    const url = new URL(req.url!, 'http://localhost')
    const path = url.pathname.slice('/local/v1/group-bridge'.length)
    const store = database.browser(browserToken)
    const profile = store.load()
    const being = bridgeBeingFor(req, url, profile)
    if (!being) return reply(res, 403, { error: 'UNKNOWN_BEING' })
    const service = createGroups({
      db: database.db,
      store,
      relay,
      origin: launch.origin,
      isLocalBeing: isLocalBeing.bind(null, profile),
      ownerName: organization(database.db, store.owner).lookup('owner')?.name ?? 'Owner',
      bridgeBeing: being,
      ...(groupsSyncTtlMs !== undefined && { syncTtlMs: groupsSyncTtlMs }),
      ...(groupBridge && { bridge: groupBridge }),
    })
    try {
      if (req.method === 'GET' && path === '/pending')
        return reply(res, 200, await service.bridge.pending())
      if (req.method === 'POST' && path === '/groups') {
        const body = await readBody(req, maxBody)
        if (
          !body ||
          typeof body.title !== 'string' ||
          !Array.isArray(body.members) ||
          !body.members.every((member) => typeof member === 'string')
        )
          return reply(res, 400, { error: 'BAD_REQUEST' })
        return reply(res, 200, await service.bridge.create(body.title, body.members))
      }
      const memberMatch = /^\/groups\/([^/]+)\/members$/.exec(path)
      if (memberMatch) {
        const id = decodeURIComponent(memberMatch[1]!)
        if (req.method === 'GET') return reply(res, 200, await service.bridge.members(id))
        if (req.method === 'POST') {
          const body = await readBody(req, maxBody)
          if (!body || typeof body.member !== 'string' || !body.member)
            return reply(res, 400, { error: 'BAD_REQUEST' })
          return reply(res, 200, await service.bridge.add(id, body.member))
        }
      }
      const messageMatch = /^\/groups\/([^/]+)\/messages$/.exec(path)
      if (messageMatch) {
        const id = decodeURIComponent(messageMatch[1]!)
        if (req.method === 'GET') return reply(res, 200, await service.bridge.read(id))
        if (req.method === 'POST') {
          const body = await readBody(req, maxBody)
          if (
            !body ||
            typeof body.text !== 'string' ||
            !body.text.trim() ||
            body.text.length > 4096
          )
            return reply(res, 400, { error: 'BAD_REQUEST' })
          return reply(res, 200, await service.bridge.send(id, body.text))
        }
      }
      return reply(res, 404, { error: 'NOT_FOUND' })
    } catch (error) {
      if (error instanceof GroupError) return reply(res, error.status, { error: error.code })
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.url?.startsWith('/local/v1/group-bridge'))
      return groupBridgeRoute(req, res)
    res.setHeader('cache-control', 'no-store')
    const expected = new URL(launch.origin)
    if (launch.port === 0) expected.port = String(req.socket.localPort)
    const origin = expected.origin
    if (
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.headersDistinct.host?.length !== 1 ||
      req.headers.host !== expected.host ||
      (req.headers.origin !== origin &&
        !(
          req.method === 'GET' &&
          req.headers.origin === undefined &&
          (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin')
        ))
    )
      return reply(res, 403, { error: 'ORIGIN' })
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
    if (req.headersDistinct.authorization?.length !== 1 || !uuid(token) || token[14] !== '4')
      return reply(res, 401, { error: 'UNAUTHORIZED' })

    if (req.url === '/local/v1/images' && req.method === 'POST')
      return uploadImage(req, res, token)
    if (req.url === '/local/v1/images/claim' && req.method === 'POST')
      return claimImages(req, res, token)
    const image = /^\/local\/v1\/images\/([^/]+)$/.exec(req.url!)
    if (image && req.method === 'GET') return downloadImage(res, token, image[1]!)
    const removeBeing = /^\/local\/v1\/(?:agents|being)\/([^/]+)$/.exec(req.url!)
    if (removeBeing && req.method === 'DELETE') {
      let ref: string
      try {
        ref = decodeURIComponent(removeBeing[1]!)
      } catch {
        return reply(res, 400, { error: 'BAD_REQUEST' })
      }
      return deleteBeing(res, token, ref)
    }
    const proxy = /^\/local\/([^/]+)\/v1\/(info|run|attach|stop|approve)$/.exec(req.url!)
    if (req.url === '/local/v1/boards' && req.method === 'GET') {
      const store = database.browser(token)
      if (!paired(store.owner)) return reply(res, 403, { error: 'UNPAIRED' })
      return boards.stream(
        store,
        store.load().agents.map(({ id }) => id),
        res,
      )
    }
    if (proxy?.[2] === 'info' && req.method === 'GET') return route(res, token, proxy[1]!)
    const run = proxy?.[2] === 'run'
    const attach = proxy?.[2] === 'attach'
    const stop = proxy?.[2] === 'stop'
    const approval = proxy?.[2] === 'approve'
    const plugin = /^\/local\/v1\/plugins\/([a-z][a-z0-9-]*)$/.exec(req.url!)
    const action =
      /^\/local\/v1\/(state|agents|history|sessions|trace|body|boards|contacts|groups|composer|organization)$/.exec(
        req.url!,
      )?.[1]
    if ((!action && !plugin && !run && !approval && !attach && !stop) || req.method !== 'POST')
      return reply(res, 404, { error: 'NOT_FOUND' })
    if (req.headers['content-type']?.split(';')[0]!.trim().toLowerCase() !== 'application/json')
      return reply(res, 415, { error: 'EXPECTED_JSON' })
    let body
    try {
      body = await readBody(req, maxBody)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if (!body) return reply(res, 413, { error: 'TOO_LARGE' })
    if (run) return route(res, token, proxy![1]!, body, 'run')
    if (attach) return route(res, token, proxy![1]!, body, 'attach')
    if (stop) return route(res, token, proxy![1]!, body, 'stop')
    // No await in this bounded read-modify-replace transaction, so concurrent updates cannot lose data.
    const store = database.browser(token)
    const tickets = req.headersDistinct['x-friday-link']
    if (action === 'state' && tickets?.length === 1) {
      try {
        fields(body, ['owner'])
        binding?.pair?.(store.owner, tickets[0]!)
      } catch {
        return reply(res, 400, { error: 'BAD_REQUEST' })
      }
    }
    if (!paired(store.owner)) return reply(res, 403, { error: 'UNPAIRED' })
    browserToken = token
    if (plugin) {
      const handler = personalPlugins[plugin[1]!]
      if (!handler) return reply(res, 404, { error: 'NOT_FOUND' })
      try {
        const result = await handler.handle(body, {
          home: beingHome,
          env,
          transport,
          agents: store.load().agents,
        })
        if (managedChannels) await sync(store)
        void connect(store, token)
        return reply(res, 200, result)
      } catch {
        return reply(res, 400, { error: 'PLUGIN_REQUEST' })
      }
    }
    if (approval) {
      const { session, id, allow } = body
      if (
        Object.keys(body).length !== 3 ||
        !uuid(session) ||
        !uuid(id) ||
        typeof allow !== 'boolean'
      )
        return reply(res, 400, { error: 'BAD_REQUEST' })
      // The native turn can outlive the HTTP connection and the Chat process.
      const agentId = proxy![1]!
      const connection = cache.get(store.owner + ':' + agentId)
      let decided
      if (runtime) {
        const selected = lookup(store.load(), agentId)
        const turnId =
          connection?.bridge.active(session)?.turnId ??
          archive(store, agentId).read(session)?.messages.at(-1)?.turnId
        if (selected && turnId) {
          decided = await runtime.call({
            op: 'approve',
            task: { name: selected.name, session, id: turnId },
            id,
            allow,
          })
        }
      } else decided = connection?.person.approve(session, id, allow)
      if (!decided) return reply(res, 409, { error: 'APPROVAL_EXPIRED' })
      connection?.bridge.decided(session)
      return reply(res, 200, { ok: true })
    }
    const previous = store.load()
    if (action === 'trace') {
      const { agent, session, turnId, after } = body
      if (
        Object.keys(body).length !== 4 ||
        typeof agent !== 'string' ||
        !uuid(session) ||
        !uuid(turnId) ||
        !Number.isSafeInteger(after) ||
        Number(after) < 0
      )
        return reply(res, 400, { error: 'BAD_REQUEST' })
      if (!lookup(previous, agent)) return reply(res, 404, { error: 'NOT_FOUND' })
      const page = traces.read(
        { owner: store.owner, codec: store.codec, agent, session, turnId },
        Number(after),
      )
      return page ? reply(res, 200, page) : reply(res, 404, { error: 'NOT_FOUND' })
    }
    if (action === 'history') return history(res, store, previous, body, token)
    if (action === 'sessions') return sessions(res, store, previous, body, token)
    if (action === 'composer') return composerStatus(res, previous, body)
    if (action === 'body') return workspace(res, previous, body)
    if (action === 'organization') {
      try {
        if (body.op === 'list' && body.owner !== undefined)
          prepareDirectory(store, previous, body.owner)
        const result = changeOrganization(organization(database.db, store.owner), body, (id) => {
          const selected = lookup(previous, id)
          if (!selected) return
          const book = books(store, id).load()
          return {
            id,
            name: selected.name,
            kind: 'being',
            address: book ? 'being:' + publicBook(book).self : null,
          }
        })
        return reply(res, 200, result)
      } catch (error) {
        const code = (error as Error).message
        return reply(
          res,
          code === 'MEMBER_NOT_FOUND' ? 404 : code === 'INVALID_ORGANIZATION_REQUEST' ? 400 : 409,
          { error: code },
        )
      }
    }
    if (action === 'contacts') return contacts(res, store, previous, body, token)
    if (action === 'groups') {
      try {
        const service = createGroups({
          db: database.db,
          store,
          relay,
          origin: launch.origin,
          isLocalBeing: isLocalBeing.bind(null, previous),
          ownerName: organization(database.db, store.owner).lookup('owner')?.name ?? 'Owner',
          bridgeBeing: env.FRIDAY_BEING_GROUP_BRIDGE_BEING || previous.agents[0]!.name,
          ...(groupsSyncTtlMs !== undefined && { syncTtlMs: groupsSyncTtlMs }),
          ...(groupBridge && { bridge: groupBridge }),
        })
        return reply(res, 200, await service.handle(body))
      } catch (error) {
        if (error instanceof GroupError) return reply(res, error.status, { error: error.code })
        return reply(res, 400, { error: 'BAD_REQUEST' })
      }
    }
    if (action === 'boards') return board(res, store, previous, body)
    const roster = previous.agents.map((ref) => ({ ...ref }))
    for (const identity of library().list()) {
      const existing = roster.find((ref) => ref.name === identity.name)
      if (existing) Object.assign(existing, identity)
      else roster.push({ id: randomUUID(), ...identity })
    }
    const extra = roster.slice(previous.agents.length)
    const current = extra.length
      ? { ...previous, agents: [...previous.agents, ...extra] }
      : previous
    let next: Profile
    try {
      next = change(current, action!, body)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if (action === 'agents') library().open(next.agents.at(-1)!)
    if (previous !== next) {
      // Preserve legacy rows for old transcripts. New rows only link a browser ID to
      // a native name. The authoritative gender and persona stay in Being.
      store.save({
        ...next,
        agents: [
          ...previous.agents,
          ...next.agents
            .slice(previous.agents.length)
            .map(({ id, name }) => ({ id, name, gender: '', persona: '' })),
        ],
      })
      for (const { id } of next.agents.slice(previous.agents.length)) boards.announce(store, id)
    }
    try {
      prepareDirectory(store, next, action === 'state' ? body.owner : undefined)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if (managedChannels) await sync(store)
    const heads: Record<string, unknown> = {}
    for (const { id } of next.agents) {
      const latest = archive(store, id).latest()
      if (latest) heads[id] = latest
    }
    const described = (ref: AgentProfile) => {
      const status = library().describe(ref.name)
      return { ...ref, ...(status.model && { model: status.model }) }
    }
    reply(res, 200, {
      sessions: true,
      ...(Object.keys(heads).length > 0 && { history: heads }),
      agents: [
        ...roster.map(described),
        ...(action === 'agents' ? [described(next.agents.at(-1)!)] : []),
      ],
    })
    void connect(store, token)
  }
  return {
    handle(req: IncomingMessage, res: ServerResponse) {
      handle(req, res).catch(() => reply(res, 503, { error: 'PROFILE_UNAVAILABLE' }))
    },
    async close() {
      for (const [key, entry] of cache) evict(key, entry)
      boards.close()
      await Promise.all(retiring)
      database.close()
      traces.close()
      native?.close()
    },
  }
}
