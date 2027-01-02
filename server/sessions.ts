import {
  SessionMessageSchema,
  SessionSummarySchema,
  type Actor,
  type SessionMember,
  type SessionMessage,
  type SessionSummary,
} from '../packages/schema/src/index'

/** The narrow Being surface Chat uses. Implementations normalize their own protocol details. */
export type SessionRuntime = {
  list(name: string): Promise<unknown>
  read(name: string, session: string): Promise<unknown>
  stop(name: string, session: string): Promise<unknown>
  interject(name: string, session: string, text: string, to?: string): Promise<unknown>
  rename?(name: string, session: string, title: string): Promise<unknown> | unknown
}

type RuntimeLike = {
  call?: (...args: any[]) => Promise<unknown>
  sessions?: SessionRuntime & {
    rename?: (name: string, session: string, title: string) => unknown
  }
}

/** Prefer a Being client namespace when present; otherwise use the runtime IPC operations. */
export function runtimeSessionSource(runtime: RuntimeLike): SessionRuntime {
  const sessions = runtime.sessions
  const call = runtime.call?.bind(runtime)
  const rename = sessions?.rename
    ? (name: string, session: string, title: string) => sessions.rename!(name, session, title)
    : call
      ? (name: string, session: string, title: string) =>
          call({ op: 'sessions.rename', name, session, title })
      : undefined
  if (sessions)
    return {
      list: (name) => Promise.resolve(sessions.list(name)),
      read: (name, session) => Promise.resolve(sessions.read(name, session)),
      stop: (name, session) => Promise.resolve(sessions.stop(name, session)),
      interject: (name, session, text, to) =>
        Promise.resolve((sessions.interject as (n: string, s: string, t: string, target?: string) => unknown)(name, session, text, to)),
      ...(rename && { rename }),
    }
  return {
    list: (name) => call!({ op: 'sessions.list', name }),
    read: (name, session) => call!({ op: 'sessions.read', name, session }),
    stop: (name, session) => call!({ op: 'sessions.stop', name, session }),
    interject: (name, session, text, to) =>
      call!({ op: 'sessions.interject', name, session, text, ...(to && { to }) }),
    ...(rename && { rename }),
  }
}

export type ParsedSessionId =
  | { source: 'local'; agentId: string; session: string }
  | { source: 'a2a'; beingName: string; session: string }

export function localSessionId(agentId: string, session: string) {
  return `local:${agentId}:${session}`
}
export function runtimeSessionId(beingName: string, session: string) {
  return `a2a:${encodeURIComponent(beingName)}:${encodeURIComponent(session)}`
}
export function parseSessionId(id: string): ParsedSessionId | undefined {
  if (id.startsWith('local:')) {
    const rest = id.slice(6)
    const at = rest.lastIndexOf(':')
    if (at <= 0 || at === rest.length - 1) return
    return { source: 'local', agentId: rest.slice(0, at), session: rest.slice(at + 1) }
  }
  if (id.startsWith('a2a:')) {
    const rest = id.slice(4)
    const at = rest.indexOf(':')
    if (at <= 0 || at === rest.length - 1) return
    try {
      return {
        source: 'a2a',
        beingName: decodeURIComponent(rest.slice(0, at)),
        session: decodeURIComponent(rest.slice(at + 1)),
      }
    } catch {
      return
    }
  }
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback)
const count = (value: unknown, fallback = 0) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
/** Transcript times are milliseconds; older Being payloads use seconds. */
export function time(value: unknown): number {
  const number = count(value)
  return number > 0 && number < 1e12 ? Math.round(number * 1000) : Math.round(number)
}

function actor(value: unknown): Actor | undefined {
  if (typeof value === 'string' && value) {
    return { kind: 'agent', id: value, name: value, principalId: value }
  }
  const raw = record(value)
  if (!raw) return
  const id = text(raw.id, text(raw.actorId))
  if (!id) return
  const kind = raw.kind === 'human' ? 'human' : 'agent'
  const name = text(raw.name) || id
  return {
    kind,
    id,
    name,
    principalId: text(raw.principalId) || (kind === 'human' ? id : 'owner'),
  }
}

function lastMessage(value: unknown): string {
  if (typeof value === 'string') return value
  const raw = record(value)
  return raw ? text(raw.text, text(raw.content)) : ''
}

const statuses = ['idle', 'running', 'stopped'] as const
function status(value: unknown): SessionSummary['status'] {
  return statuses.includes(value as (typeof statuses)[number])
    ? (value as SessionSummary['status'])
    : 'idle'
}

export function normalizeRuntimeSessions(
  value: unknown,
  beingName: string,
): { session: string; summary: SessionSummary; updatedAt?: number }[] {
  const raw = record(value)
  const items = Array.isArray(value) ? value : Array.isArray(raw?.items) ? raw.items : []
  const results: { session: string; summary: SessionSummary; updatedAt?: number }[] = []
  for (const item of items) {
    const entry = record(item)
    if (!entry) continue
    const session = text(entry.session, text(entry.id))
    if (!session) continue
    const participants = Array.isArray(entry.participants)
      ? entry.participants.map(actor).filter((value): value is Actor => !!value)
      : []
    const members = Array.isArray(entry.members)
      ? entry.members
          .map((value) => {
            const member = record(value)
            if (!member) return
            const actorId = text(member.actorId)
            if (!actorId || (member.role !== 'participant' && member.role !== 'observer')) return
            return { actorId, role: member.role } satisfies SessionMember
          })
          .filter((value): value is SessionMember => !!value)
      : []
    const kind = entry.kind === 'human' || entry.kind === 'group' ? entry.kind : 'a2a'
    const title = text(entry.title, text(entry.goal)) || session
    const schedule = record(entry.schedule)
    const nextCheckAt = entry.nextCheckAt ?? schedule?.nextCheckAt
    const interest = entry.interest ?? schedule?.interest
    const relevance = entry.relevance ?? schedule?.relevance
    const summary = SessionSummarySchema.parse({
      id: session,
      kind,
      title,
      ...(typeof entry.goal === 'string' && { goal: entry.goal }),
      participants: participants.length
        ? participants
        : [
            { kind: 'human', id: 'self', name: '我', principalId: 'self' },
            { kind: 'agent', id: beingName, name: beingName, principalId: 'owner' },
          ],
      members,
      lastMessage: lastMessage(entry.lastMessage),
      unread: Math.floor(count(entry.unread)),
      status: status(entry.status),
      ...(typeof nextCheckAt === 'number' && {
        nextCheckAt: time(nextCheckAt),
      }),
      ...(typeof interest === 'number' && { interest }),
      ...(typeof relevance === 'number' && { relevance }),
    })
    results.push({
      session,
      summary,
      ...(typeof entry.updatedAt === 'number' && { updatedAt: time(entry.updatedAt) }),
    })
  }
  return results
}

export function normalizeRuntimeMessages(value: unknown, beingName: string): SessionMessage[] {
  const raw = record(value)
  const items = Array.isArray(value) ? value : Array.isArray(raw?.messages) ? raw.messages : []
  const messages: SessionMessage[] = []
  for (const item of items) {
    const entry = record(item)
    if (!entry) continue
    const id = text(entry.id)
    if (!id) continue
    const senderId = text(entry.senderId, text(entry.author, 'being'))
    const senderKind = entry.senderKind === 'human' ? 'human' : 'agent'
    const role = entry.role === 'user' || entry.role === 'tool' ? entry.role : 'assistant'
    const parsed = SessionMessageSchema.safeParse({
      id,
      senderId,
      senderName: text(
        entry.senderName,
        senderId === 'self' ? '我' : senderId === beingName ? beingName : senderId,
      ),
      senderKind,
      role,
      text: text(entry.text, text(entry.content)),
      ...(Array.isArray(entry.parts) && { parts: entry.parts }),
      ...(text(entry.to) && { to: text(entry.to) }),
      at: time(entry.at ?? entry.createdAt),
    })
    if (parsed.success) messages.push(parsed.data)
  }
  return messages
}
