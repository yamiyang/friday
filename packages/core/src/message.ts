import {
  AgentSystemSchema,
  type AgentSystem,
  decodeFridayTag,
  encodeFridayTag,
  FRIDAY_TAG,
  KIND_CHAT,
  MAX_TEXT_LENGTH,
  type MessageContent,
  type Part,
} from '@friday/schema'
import type { UnsignedEvent } from 'nostr-tools/pure'
import { conversationId, uniqueSorted } from './conversation'
import { HEX64 } from './identity'

export interface ChatMessage {
  /** Rumor id: stable across every copy of the message. */
  id: string
  conversationId: string
  author: string
  /** Sorted, unique, includes author. For group messages: `[author, group pubkey]`. */
  participants: string[]
  /** Unix seconds. */
  createdAt: number
  text: string
  parts?: Part[]
  system?: AgentSystem
  replyTo?: string
  /** Group pubkey: the conversation id of a shared-key group chat. */
  group?: string
  /** Display name the author chose (group chats; untrusted, display only). */
  senderName?: string
  /** Symmetric conversation topic id (UUID) and display name, carried in the encrypted rumor. */
  sessionId?: string
  sessionName?: string
}

// Dedicated encrypted inner kind: legacy kind-14-only clients ignore typing, never treating it as chat.
export const KIND_HUMAN_TYPING = 20014
export const SESSION_TAG = 'friday-session'
export const SESSION_NAME_MAX = 80
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function validSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value)
}
export type Rumor = UnsignedEvent & { id: string }

function tagValues(tags: string[][], name: string): string[] {
  return tags.flatMap((t) => (t[0] === name && typeof t[1] === 'string' ? [t[1]] : []))
}

export function buildRumor(
  author: string,
  recipients: string[],
  content: MessageContent,
  opts: {
    createdAt: number
    replyTo?: string
    group?: string
    name?: string
    sessionId?: string
    sessionName?: string
  },
): UnsignedEvent {
  const tags = recipients.map((p) => ['p', p])
  if (opts.replyTo) tags.push(['e', opts.replyTo, '', 'reply'])
  if (opts.group) tags.push(['group', opts.group])
  if (opts.name) tags.push(['name', opts.name])
  if (opts.sessionId !== undefined) {
    if (!validSessionId(opts.sessionId)) throw new Error('INVALID_SESSION')
    if (
      opts.sessionName !== undefined &&
      (typeof opts.sessionName !== 'string' || opts.sessionName.length > SESSION_NAME_MAX)
    )
      throw new Error('INVALID_SESSION')
    const name = opts.sessionName?.trim()
    tags.push([
      SESSION_TAG,
      JSON.stringify({ id: opts.sessionId, ...(name && { name }) }),
    ])
  }
  if (content.system !== undefined) tags.push(['friday-system', JSON.stringify(AgentSystemSchema.parse(content.system))])
  if (content.parts?.length) tags.push([FRIDAY_TAG, encodeFridayTag(content.parts)])
  const kind = content.parts?.some(p => p.type === 'x-human-typing') ? KIND_HUMAN_TYPING : KIND_CHAT
  return { kind, pubkey: author, created_at: opts.createdAt, tags, content: content.text }
}

export function rumorToMessage(rumor: Rumor): ChatMessage | null {
  if (rumor.kind !== KIND_CHAT && rumor.kind !== KIND_HUMAN_TYPING) return null
  const recipients = tagValues(rumor.tags, 'p').filter((p) => HEX64.test(p))
  const participants = uniqueSorted([rumor.pubkey, ...recipients])
  const replyTo = tagValues(rumor.tags, 'e')[0]
  const fridayTags = tagValues(rumor.tags, FRIDAY_TAG)
  // Reserved controls must never lose classification by failing strict envelope validation.
  for (const raw of fridayTags) {
    let reserved = /x-agent-(?:activity|capability)|x-human-typing/.test(raw)
    try {
      const envelope = JSON.parse(raw)
      reserved ||= Array.isArray(envelope?.parts) && envelope.parts.some((p: unknown) => !!p && typeof p === 'object' && ['x-agent-activity', 'x-agent-capability', 'x-human-typing'].includes((p as { type: string }).type))
    } catch { /* raw reserved marker still fails closed */ }
    if (reserved) {
      const decoded = decodeFridayTag(raw)
      if (fridayTags.length !== 1 || !decoded || !decoded.some(p => p.type === 'x-agent-activity' || p.type === 'x-agent-capability' || p.type === 'x-human-typing')) return null
    }
  }
  const parts = decodeFridayTag(fridayTags[0])
  if (rumor.kind === KIND_HUMAN_TYPING && (parts?.length !== 1 || parts[0]?.type !== 'x-human-typing' || rumor.content !== '' || tagValues(rumor.tags, 'group').length || tagValues(rumor.tags, 'friday-system').length || replyTo)) return null
  const group = tagValues(rumor.tags, 'group').find((g) => HEX64.test(g))
  if (group && !participants.includes(group)) return null
  const systemTags = tagValues(rumor.tags, 'friday-system')
  let system: AgentSystem | undefined
  if (systemTags.length) {
    if (systemTags.length !== 1 || systemTags[0]!.length > 48_064) return null
    try { system = AgentSystemSchema.parse(JSON.parse(systemTags[0]!)) } catch { return null }
  }
  const senderName = tagValues(rumor.tags, 'name')[0]?.slice(0, 64)
  const sessionTags = tagValues(rumor.tags, SESSION_TAG)
  let sessionId: string | undefined
  let sessionName: string | undefined
  if (sessionTags.length) {
    if (sessionTags.length !== 1) return null
    try {
      const parsed = JSON.parse(sessionTags[0]!)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      if (Object.keys(parsed).some((key) => key !== 'id' && key !== 'name')) return null
      if (!validSessionId(parsed.id)) return null
      if (
        parsed.name !== undefined &&
        (typeof parsed.name !== 'string' || parsed.name.length > SESSION_NAME_MAX)
      )
        return null
      sessionId = parsed.id
      if (parsed.name !== undefined) sessionName = parsed.name
    } catch {
      return null
    }
  }
  return {
    id: rumor.id,
    conversationId: group ?? conversationId(participants),
    author: rumor.pubkey,
    participants,
    createdAt: rumor.created_at,
    text: String(rumor.content).slice(0, MAX_TEXT_LENGTH),
    ...(system !== undefined && { system }),
    ...(parts && { parts }),
    ...(replyTo && { replyTo }),
    ...(group && { group }),
    ...(senderName && { senderName }),
    ...(sessionId !== undefined && { sessionId }),
    ...(sessionName !== undefined && { sessionName }),
  }
}

export function compareMessages(a: ChatMessage, b: ChatMessage): number {
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}
