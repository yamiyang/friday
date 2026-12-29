import { finalizeEvent, verifyEvent, type NostrEvent } from 'nostr-tools/pure'
import type { Identity } from './identity'

export interface Enrollment { owner: string; nonce: string; agents: string[]; relays: string[]; name?: string; at: number; expiresAt: number }
export const ENROLLMENT_TTL_MS = 300000
const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const exact = (v: object, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k))
function payload(input: unknown): Enrollment | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const d = input as Enrollment
  if (!exact(d, ['owner', 'nonce', 'agents', 'relays', 'name', 'at', 'expiresAt']) || !hex(d.owner) || typeof d.nonce !== 'string' || !/^[a-f0-9-]{36}$/.test(d.nonce) || !Number.isSafeInteger(d.at) || d.at < 0 || d.expiresAt !== d.at + ENROLLMENT_TTL_MS) return
  if (!Array.isArray(d.agents) || !d.agents.length || d.agents.length > 16 || !d.agents.every(hex) || d.agents.includes(d.owner) || new Set(d.agents).size !== d.agents.length) return
  if (!Array.isArray(d.relays) || !d.relays.length || d.relays.length > 16 || new Set(d.relays).size !== d.relays.length || !d.relays.every(r => {
    try { const u = new URL(r); return typeof r === 'string' && r.length <= 2048 && ['ws:', 'wss:'].includes(u.protocol) && !u.username && !u.password && !u.hash } catch { return false }
  })) return
  if ('name' in d && (typeof d.name !== 'string' || d.name.length > 64 || /[\x00-\x1f\x7f]/.test(d.name))) return
  return structuredClone(d)
}
export function createEnrollmentTicket(identity: Identity, options: Pick<Enrollment, 'agents' | 'relays' | 'name'>, now = Date.now()): NostrEvent {
  const data = payload({ ...options, owner: identity.pubkey, nonce: crypto.randomUUID(), at: now, expiresAt: now + ENROLLMENT_TTL_MS })
  if (!data) throw new Error('INVALID_ENROLLMENT')
  return finalizeEvent({ kind: 27236, created_at: Math.floor(now / 1000), tags: [['d', 'friday-device-enrollment-v1']], content: JSON.stringify(data) }, identity.secretKey)
}
/** Fresh clone defeats verifyEvent's cached signature-validity symbol on mutable objects. */
export function verifyEnrollmentTicket(input: unknown, now?: number): Enrollment | undefined {
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !exact(input, ['id', 'pubkey', 'created_at', 'kind', 'tags', 'content', 'sig'])) return
    const event = JSON.parse(JSON.stringify(input)) as NostrEvent
    if (event.kind !== 27236 || JSON.stringify(event.tags) !== '[["d","friday-device-enrollment-v1"]]' || typeof event.content !== 'string' || event.content.length > 40000 || !verifyEvent(event)) return
    const data = payload(JSON.parse(event.content))
    if (!data || data.owner !== event.pubkey || event.created_at !== Math.floor(data.at / 1000)) return
    if (now !== undefined && (!Number.isSafeInteger(now) || data.at > now + 2000 || data.expiresAt <= now)) return
    return data
  } catch { return }
}
