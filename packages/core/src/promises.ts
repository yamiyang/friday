import type { Part } from '@friday/schema'
import { conversationId } from './conversation'
import { HEX64 } from './identity'
import { type ChatMessage, compareMessages } from './message'
import type { ChatStore } from './store'

/** Canonical lowercase RFC 4122 UUID v4, matching crypto.randomUUID(). */
export const PROMISE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export const MAX_PROMISE_TITLE = 2000
/** Last whole Unix second in year 9999, safely representable as JS Date milliseconds. */
export const MAX_PROMISE_DUE = 253402300799
export type PromiseData =
  | { v: 1; action: 'create'; id: string; title: string; due: number }
  | { v: 1; action: 'complete' | 'nudge'; id: string }
export type PromisePart = Extract<Part, { data: unknown }> & { type: 'x-promise'; data: PromiseData }
export interface PromiseItem {
  id: string
  title: string
  /** Unix seconds (not milliseconds). */
  due: number
  /** Authenticated message author, never a payload identity. */
  author: string
  createdAt: number
  /** Canonical authenticated create message id; actions must reply to this exact id. */
  messageId: string
  conversation: string
  completedAt?: number
  nudgeCount: number
}

/** Exact plain-data contract. Unknown fields/versions/actions fail closed. Never coerces. */
export function parsePromiseData(input: unknown): PromiseData | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const proto = Object.getPrototypeOf(input)
  if (proto !== Object.prototype && proto !== null) return undefined
  const descriptors = Object.getOwnPropertyDescriptors(input)
  if (Reflect.ownKeys(input).some(k => typeof k !== 'string' || !('value' in descriptors[k]!))) return undefined
  const data = input as Record<string, unknown>
  if (data.v !== 1 || typeof data.id !== 'string' || !PROMISE_ID.test(data.id)) return undefined
  const keys = Object.keys(descriptors).sort().join(',')
  if (data.action === 'create') {
    if (keys !== 'action,due,id,title,v' || typeof data.title !== 'string' || !data.title.trim() ||
      data.title.length > MAX_PROMISE_TITLE || typeof data.due !== 'number' || !Number.isSafeInteger(data.due) ||
      data.due < 0 || data.due > MAX_PROMISE_DUE) return undefined
    return { v: 1, action: 'create', id: data.id, title: data.title, due: data.due }
  }
  if ((data.action === 'complete' || data.action === 'nudge') && keys === 'action,id,v') {
    return { v: 1, action: data.action, id: data.id }
  }
  return undefined
}

/** Shared send factory; creates a fresh validated payload so callers cannot spoof ownership. */
export function promisePart(data: unknown): PromisePart {
  const parsed = parsePromiseData(data)
  if (!parsed) throw new Error('Invalid Promise data')
  return { type: 'x-promise', data: parsed }
}

function validContext(m: ChatMessage): boolean {
  if (!HEX64.test(m.id) || !HEX64.test(m.author) || !Number.isSafeInteger(m.createdAt) || m.createdAt < 0 ||
    !Array.isArray(m.participants) || !m.participants.length ||
    m.participants.some(p => typeof p !== 'string' || !HEX64.test(p)) || !m.participants.includes(m.author)) return false
  return m.group !== undefined
    ? HEX64.test(m.group) && m.conversationId === m.group && m.participants.includes(m.group)
    : m.conversationId === conversationId(m.participants)
}

/**
 * Pure deterministic projection of already authenticated/decrypted ChatMessages.
 * Transport verification and group membership/decryption belong to FridayClient, not custom data.
 * First create by (createdAt, message id) wins per (conversation, authenticated author, UUID).
 * Other authors' UUID collisions remain distinct. Actions must explicitly reply to the
 * canonical create message id in the same conversation and match its UUID; completion also
 * requires its authenticated author. Two passes support late create delivery. Every distinct
 * nudge message counts once. Missing/ambiguous references fail closed, including legacy actions.
 */
export function projectPromises(messages: readonly ChatMessage[]): PromiseItem[] {
  const copies = new Map<string, { message: ChatMessage; fingerprint: string; conflict: boolean }>()
  for (const m of messages) {
    // Only signed-message fields affect replay identity; property insertion order is irrelevant.
    const fingerprint = JSON.stringify([m.conversationId, m.author, m.participants, m.createdAt, m.group, m.replyTo,
      m.text, m.parts?.map(p => p.type === 'x-promise' ? ['x-promise', parsePromiseData((p as PromisePart).data) ?? null] : [p.type])])
    const prior = copies.get(m.id)
    if (!prior) copies.set(m.id, { message: m, fingerprint, conflict: false })
    else if (prior.fingerprint !== fingerprint) prior.conflict = true
  }
  const events: { message: ChatMessage; data: PromiseData }[] = []
  for (const { message, conflict } of copies.values()) {
    if (conflict || !validContext(message)) continue
    const parts = message.parts?.filter(p => p.type === 'x-promise') ?? []
    if (parts.length !== 1) continue
    const data = parsePromiseData((parts[0] as PromisePart).data)
    if (data) events.push({ message, data })
  }
  events.sort((a, b) => compareMessages(a.message, b.message))
  const key = (conversation: string, author: string, id: string): string => `${conversation}:${author}:${id}`
  const items = new Map<string, PromiseItem>()
  const creations = new Map<string, PromiseItem>()
  for (const { message: m, data } of events) {
    if (data.action !== 'create') continue
    const scope = key(m.conversationId, m.author, data.id)
    if (items.has(scope)) continue
    const item: PromiseItem = { id: data.id, title: data.title, due: data.due, author: m.author,
      createdAt: m.createdAt, messageId: m.id, conversation: m.conversationId, nudgeCount: 0 }
    items.set(scope, item)
    creations.set(m.id, item)
  }
  for (const { message: m, data } of events) {
    if (data.action === 'create' || typeof m.replyTo !== 'string' || !HEX64.test(m.replyTo)) continue
    const item = creations.get(m.replyTo)
    if (!item || item.conversation !== m.conversationId || item.id !== data.id) continue
    if (data.action === 'complete' && m.author === item.author && item.completedAt === undefined) item.completedAt = m.createdAt
    if (data.action === 'nudge') item.nudgeCount++
  }
  return [...items.values()]
}

/**
 * ChatStore has a timestamp-only `before`, not an id cursor. Walking that cursor would
 * silently drop a busy second at a page boundary. Grow the most-recent window instead,
 * until the documented limit returns fewer rows. No Infinity/limit=0/unlimited sentinel,
 * no order assumption and no invented pagination API. Never return a knowingly partial list.
 */
export async function listConversationPromises(store: ChatStore, conversation: string): Promise<PromiseItem[]> {
  let limit = 256
  let previousCount = -1
  for (;;) {
    const messages = await store.listMessages(conversation, { limit })
    if (messages.length < limit) return projectPromises(messages.filter(m => m.conversationId === conversation))
    if (messages.length <= previousCount || limit > Number.MAX_SAFE_INTEGER / 2) throw new Error('Promise history could not be loaded completely')
    previousCount = messages.length
    limit *= 2
  }
}
