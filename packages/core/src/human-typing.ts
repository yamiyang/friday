import type { Part } from '@friday/schema'
import { conversationId } from './conversation'

export const HUMAN_TYPING_PART = 'x-human-typing'
export const HUMAN_TYPING_TTL_MS = 8000
export const HUMAN_TYPING_WINDOW_MS = 60000
export interface HumanTyping {
  v: 1
  sender: string
  recipient: string
  conversation: string
  stream: string
  startedAt: number
  seq: number
  state: 'active' | 'stopped'
  at: number
  ttl: number
}
const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const integer = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
export function parseHumanTyping(input: unknown): HumanTyping | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const d = input as Record<string, unknown>
  if (Object.keys(d).sort().join(',') !== 'at,conversation,recipient,sender,seq,startedAt,state,stream,ttl,v') return
  if (d.v !== 1 || !hex(d.sender) || !hex(d.recipient) || d.sender === d.recipient || d.conversation !== conversationId([d.sender, d.recipient])) return
  if (typeof d.stream !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(d.stream)) return
  if (!integer(d.startedAt) || !integer(d.at) || d.at < d.startedAt || d.at - d.startedAt >= HUMAN_TYPING_WINDOW_MS || !integer(d.seq) || d.seq < 1 || !integer(d.ttl) || d.ttl < 1000 || d.ttl > HUMAN_TYPING_TTL_MS || !['active', 'stopped'].includes(d.state as string)) return
  return { ...d } as unknown as HumanTyping
}
export function humanTypingPart(d: HumanTyping): Part {
  const parsed = parseHumanTyping(d)
  if (!parsed) throw new Error('Invalid human typing control')
  return { type: HUMAN_TYPING_PART, data: parsed }
}
export function isHumanTypingControl(m: { parts?: readonly { type: string }[] }): boolean {
  return !!m.parts?.some(p => p.type === HUMAN_TYPING_PART)
}
interface Envelope {
  author: string; participants: string[]; conversationId: string; text: string
  group?: unknown; system?: unknown; replyTo?: unknown
  parts?: readonly { type: string; data?: unknown }[]
}
/** Memory-only authenticated DM leases. No request inference or Agent authorization changes.
 * Keep terminal/high-water heads through the entire stream window, including terminal-first delivery.
 * Capacity exhaustion fails closed rather than evicting live replay protection.
 */
export class HumanTypingTracker {
  private heads = new Map<string, { data: HumanTyping; expires: number }>()
  private readonly recipient: string
  constructor(recipient: string) { this.recipient = recipient }
  accept(m: Envelope, now = Date.now()): boolean {
    if (!integer(now) || m.text !== '' || m.group || m.system !== undefined || m.replyTo !== undefined || m.parts?.length !== 1) return false
    const part = m.parts[0]
    const d = part?.type === HUMAN_TYPING_PART ? parseHumanTyping(part.data) : undefined
    if (!d || d.recipient !== this.recipient || d.sender !== m.author || d.conversation !== m.conversationId || m.participants.length !== 2 || new Set(m.participants).size !== 2 || !m.participants.includes(d.sender) || !m.participants.includes(this.recipient)) return false
    if (d.at > now + 2000 || d.at + d.ttl <= now || d.startedAt + HUMAN_TYPING_WINDOW_MS <= now) return false
    const key = JSON.stringify([d.sender, d.conversation])
    const previous = this.heads.get(key)?.data
    if (previous) {
      if (d.stream === previous.stream) {
        if (previous.state === 'stopped' || d.startedAt !== previous.startedAt || d.seq <= previous.seq || d.at < previous.at) return false
      } else if (d.startedAt <= previous.startedAt) return false
    }
    for (const [k, r] of this.heads) if (r.data.startedAt + HUMAN_TYPING_WINDOW_MS + 2000 <= now) this.heads.delete(k)
    if (!this.heads.has(key) && this.heads.size >= 256) return false
    this.heads.set(key, { data: d, expires: Math.min(now, d.at) + d.ttl })
    return true
  }
  current(sender: string, conversation: string, now = Date.now()): HumanTyping | undefined {
    const r = this.heads.get(JSON.stringify([sender, conversation]))
    return r && r.data.state === 'active' && r.expires > now && r.data.startedAt + HUMAN_TYPING_WINDOW_MS > now ? r.data : undefined
  }
  clear(): void { this.heads.clear() }
}
