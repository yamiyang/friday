import { signal } from '@kinyo/ui'
import { SessionMessageSchema, SessionSummarySchema, type SessionMessage, type SessionSummary } from '@friday/schema'
import { z } from 'zod'
import { postPersonal } from './personal'
import { markReadGroup, parseGroupSession, readGroup, renameGroup, sendGroup } from './groups'

const listSchema = z.object({ items: z.array(SessionSummarySchema) })
const readSchema = z.object({ messages: z.array(SessionMessageSchema) })
const okSchema = z.object({ ok: z.boolean() })

async function request<T>(body: object, schema: z.ZodType<T>, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(12000)
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await postPersonal('sessions', body, active)
  if (!response.ok) throw new Error('Sessions unavailable')
  const value = schema.parse(await response.json())
  active.throwIfAborted()
  return value
}

export function parseLocalSession(id: string) {
  if (!id.startsWith('local:')) return
  const rest = id.slice(6)
  const at = rest.lastIndexOf(':')
  if (at <= 0 || at === rest.length - 1) return
  return { agentId: rest.slice(0, at), session: rest.slice(at + 1) }
}

export function parseA2ASession(id: string) {
  if (!id.startsWith('a2a:')) return
  const rest = id.slice(4)
  const at = rest.indexOf(':')
  if (at <= 0 || at === rest.length - 1) return
  try {
    return {
      beingName: decodeURIComponent(rest.slice(0, at)),
      session: decodeURIComponent(rest.slice(at + 1)),
    }
  } catch {
    return
  }
}

/** Generic server-side session list, transcript and owner controls. */
export function createUnifiedSessions() {
  const items = signal<SessionSummary[]>([])
  const loading = signal(false)
  const failed = signal(false)
  async function refresh() {
    loading.value = true
    failed.value = false
    try {
      items.value = (await request({ op: 'list' }, listSchema)).items
    } catch {
      failed.value = true
    } finally {
      loading.value = false
    }
  }
  async function read(session: string, signal?: AbortSignal): Promise<SessionMessage[]> {
    const group = parseGroupSession(session)
    if (group) return await readGroup(group, signal)
    return (await request({ op: 'read', session }, readSchema, signal)).messages
  }
  async function stop(session: string): Promise<boolean> {
    if (parseGroupSession(session)) return false
    return (await request({ op: 'stop', session }, okSchema)).ok
  }
  async function interject(session: string, text: string, to?: string): Promise<boolean> {
    const group = parseGroupSession(session)
    if (group) return await sendGroup(group, text)
    return (await request({ op: 'interject', session, text, ...(to && { to }) }, okSchema)).ok
  }
  async function rename(session: string, title: string): Promise<boolean> {
    const group = parseGroupSession(session)
    if (group) {
      await renameGroup(group, title)
      return true
    }
    return (await request({ op: 'rename', session, title }, okSchema)).ok
  }
  async function markRead(session: string): Promise<boolean> {
    const group = parseGroupSession(session)
    if (!group) return true
    return await markReadGroup(group)
  }
  async function archive(session: string): Promise<boolean> {
    return (await request({ op: 'archive', session }, okSchema)).ok
  }
  async function unarchive(session: string): Promise<boolean> {
    return (await request({ op: 'unarchive', session }, okSchema)).ok
  }
  async function archived(): Promise<SessionSummary[]> {
    return (await request({ op: 'archived' }, listSchema)).items
  }
  let polling: ReturnType<typeof setInterval> | undefined
  function startPolling() {
    if (!polling) polling = setInterval(() => void refresh(), 2000)
  }
  function stopPolling() {
    if (polling) {
      clearInterval(polling)
      polling = undefined
    }
  }
  return {
    items,
    loading,
    failed,
    refresh,
    read,
    stop,
    interject,
    rename,
    markRead,
    archive,
    unarchive,
    archived,
    startPolling,
    stopPolling,
  }
}
