import type { Part } from '@friday/schema'

/** Encrypted custom part; never a visible chat message or model input. Times are milliseconds. */
export const AGENT_ACTIVITY_PART = 'x-agent-activity'
export const ACTIVITY_TTL_MS = 8_000
export type AgentActivityState = 'active' | 'completed' | 'failed' | 'cancelled'
export interface AgentActivity {
  v: 1
  owner: string
  agent: string
  conversation: string
  request: string
  seq: number
  state: AgentActivityState
  at: number
  ttl: number
}
const hex = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const integer = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0
export function parseAgentActivity(input: unknown): AgentActivity | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const d = input as Record<string, unknown>
  if (Object.keys(d).sort().join(',') !== 'agent,at,conversation,owner,request,seq,state,ttl,v') return
  if (d.v !== 1 || !hex(d.owner) || !hex(d.agent) || d.owner === d.agent || !hex(d.request)) return
  if (typeof d.conversation !== 'string' || !d.conversation || d.conversation.length > 256) return
  if (!integer(d.seq) || d.seq < 1 || !integer(d.at) || !integer(d.ttl) || d.ttl < 1000 || d.ttl > ACTIVITY_TTL_MS) return
  if (!['active', 'completed', 'failed', 'cancelled'].includes(d.state as string)) return
  return { ...d } as unknown as AgentActivity
}
export function activityPart(activity: AgentActivity): Part { return { type: AGENT_ACTIVITY_PART, data: activity } }
export function isAgentActivityControl(message: { parts?: readonly { type: string; data?: unknown }[] }): boolean {
  return !!message.parts?.some(p => p.type === AGENT_ACTIVITY_PART)
}
interface ActivityMessage {
  author: string
  conversationId: string
  participants: string[]
  group?: unknown
  text: string
  parts?: readonly { type: string; data?: unknown }[]
}
interface RequestRecord { agent: string; conversation: string; request: string; registeredAt: number; order: number; seq: number; terminal: boolean; latest?: AgentActivity; expires: number }
const REQUEST_WINDOW_MS = 24 * 60 * 60 * 1000
/** Fixed vocabulary only: no payloads, identities or exception strings in diagnostic snapshots. */
export const ACTIVITY_REJECTION_REASONS = ['unpaired', 'invalid_envelope', 'invalid_payload', 'scope_mismatch', 'request_missing', 'terminal', 'sequence', 'request_expired', 'before_request', 'clock_future', 'signal_expired'] as const
export type ActivityRejectionReason = typeof ACTIVITY_REJECTION_REASONS[number]
export interface ActivityDiagnostics {
  pairedAtSend: boolean | null
  requestRegistered: boolean
  controlReceived: number
  accepted: number
  ageMs: number | null
  signalAgeMs: number | null
  rejected: Record<ActivityRejectionReason, number>
}
interface DiagnosticRecord { pairedAtSend: boolean | null; controlReceived: number; accepted: number; receivedAt?: number; signalAt?: number; rejected: Record<ActivityRejectionReason, number> }
const counters = (): Record<ActivityRejectionReason, number> => Object.fromEntries(ACTIVITY_REJECTION_REASONS.map(reason => [reason, 0])) as Record<ActivityRejectionReason, number>
const increment = (n: number): number => Math.min(Number.MAX_SAFE_INTEGER, n + 1)
/** Memory only. Recreate on account change/reload; never feed historical or persisted events.
 * Register only an actually sent, authenticated owner's request, not pending composer text.
 * Bounded fail-closed eviction; losing a registration only hides status, never invents activity.
 */
export class AgentActivityTracker {
  private records = new Map<string, RequestRecord>()
  private heads = new Map<string, number>()
  private order = 0
  private diagnosticRecords = new Map<string, DiagnosticRecord>()
  private diagnostic(agent: string, conversation: string): DiagnosticRecord {
    const key = this.key(agent, conversation)
    let record = this.diagnosticRecords.get(key)
    if (!record) {
      if (this.diagnosticRecords.size >= 256) this.diagnosticRecords.delete(this.diagnosticRecords.keys().next().value!)
      record = { pairedAtSend: null, controlReceived: 0, accepted: 0, rejected: counters() }
      this.diagnosticRecords.set(key, record)
    }
    return record
  }
  /** Observation only. Calling this never creates an authorized request. */
  noteSend(agent: string, conversation: string, paired: boolean): void {
    this.diagnostic(agent, conversation).pairedAtSend = paired
  }
  diagnostics(agent: string, conversation: string, now = Date.now()): ActivityDiagnostics {
    const d = this.diagnosticRecords.get(this.key(agent, conversation))
    return {
      pairedAtSend: d?.pairedAtSend ?? null,
      requestRegistered: [...this.records.values()].some(r => r.agent === agent && r.conversation === conversation && now - r.registeredAt < REQUEST_WINDOW_MS),
      controlReceived: d?.controlReceived ?? 0,
      accepted: d?.accepted ?? 0,
      ageMs: d?.receivedAt === undefined ? null : Math.max(0, now - d.receivedAt),
      // Signed but sender-clock-derived; negative age is useful clock-skew evidence.
      signalAgeMs: d?.signalAt === undefined ? null : now - d.signalAt,
      rejected: { ...(d?.rejected ?? counters()) },
    }
  }
  private readonly owner: string
  constructor(owner: string) { this.owner = owner }
  private key(agent: string, conversation: string): string { return JSON.stringify([agent, conversation]) }
  registerRequest(agent: string, conversation: string, request: string, now = Date.now()): void {
    if (!hex(this.owner) || !hex(agent) || agent === this.owner || !hex(request) || !conversation || conversation.length > 256 || !integer(now)) return
    const id = JSON.stringify([agent, conversation, request])
    if (this.records.has(id)) return
    for (const [key, record] of this.records) if (now - record.registeredAt >= REQUEST_WINDOW_MS) this.records.delete(key)
    if (this.records.size >= 256) this.records.delete(this.records.keys().next().value!)
    this.records.set(id, { agent, conversation, request, registeredAt: now, order: ++this.order, seq: 0, terminal: false, expires: 0 })
  }
  accept(message: ActivityMessage, now = Date.now(), paired = true): boolean {
    const diagnostic = this.diagnostic(message.author, message.conversationId)
    diagnostic.controlReceived = increment(diagnostic.controlReceived)
    if (integer(now)) diagnostic.receivedAt = now
    const reject = (reason: ActivityRejectionReason): false => {
      diagnostic.rejected[reason] = increment(diagnostic.rejected[reason])
      return false
    }
    if (!paired) return reject('unpaired')
    if (!integer(now) || message.text !== '' || message.group || message.parts?.length !== 1) return reject('invalid_envelope')
    const part = message.parts[0]
    const d = part?.type === AGENT_ACTIVITY_PART ? parseAgentActivity(part.data) : undefined
    if (!d) return reject('invalid_payload')
    diagnostic.signalAt = d.at
    if (d.owner !== this.owner || d.agent !== message.author || d.conversation !== message.conversationId) return reject('scope_mismatch')
    if (message.participants.length !== 2 || !message.participants.includes(this.owner) || !message.participants.includes(d.agent)) return reject('scope_mismatch')
    const r = this.records.get(JSON.stringify([d.agent, d.conversation, d.request]))
    if (!r) return reject('request_missing')
    if (r.terminal) return reject('terminal')
    if (d.seq <= r.seq) return reject('sequence')
    if (now - r.registeredAt >= REQUEST_WINDOW_MS) return reject('request_expired')
    if (d.at < r.registeredAt - 2000) return reject('before_request')
    if (d.at > now + 2000) return reject('clock_future')
    if (d.at + d.ttl <= now) return reject('signal_expired')
    diagnostic.accepted = increment(diagnostic.accepted)
    r.seq = d.seq
    r.terminal = d.state !== 'active'
    r.latest = d
    // Never extend sender expiry due to slow/replayed delivery or a clock ahead of ours.
    r.expires = Math.min(now, d.at) + d.ttl
    const key = this.key(d.agent, d.conversation)
    if (r.order >= (this.heads.get(key) ?? 0)) this.heads.set(key, r.order)
    // Bound heads as well; no deleted head can revive an older record (records are discarded too).
    if (this.heads.size > 256) {
      const oldest = this.heads.keys().next().value!
      this.heads.delete(oldest)
      for (const [id, record] of this.records) if (this.key(record.agent, record.conversation) === oldest) this.records.delete(id)
    }
    return true
  }
  clearAgent(agent: string): void {
    for (const [id, record] of this.records) if (record.agent === agent) this.records.delete(id)
    for (const key of this.heads.keys()) if (JSON.parse(key)[0] === agent) this.heads.delete(key)
  }
  current(agent: string, conversation: string, now = Date.now()): AgentActivity | undefined {
    const head = this.heads.get(this.key(agent, conversation))
    const r = [...this.records.values()].find(r => r.order === head)
    return r && !r.terminal && r.expires > now && now - r.registeredAt < REQUEST_WINDOW_MS ? r.latest : undefined
  }
}
