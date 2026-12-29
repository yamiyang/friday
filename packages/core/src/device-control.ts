import type { Part } from '@friday/schema'
import type { NostrEvent } from 'nostr-tools/pure'
import { verifyEnrollmentTicket } from './enrollment'
import { conversationId } from './conversation'
import type { ChatMessage, Rumor } from './message'

export const DEVICE_CONTROL_PART = 'x-device-control'
export const DEVICE_CONTROL_WINDOW_MS = 180000
/** Fixed wire reasons; never serialize exception text or host/permission details. */
export const DEVICE_CONTROL_ERRORS = ['unauthorized', 'invalid-request', 'device-not-found', 'device-offline', 'busy', 'timeout', 'spawn-failed', 'cancelled', 'internal-error'] as const
export type DeviceControlError = typeof DEVICE_CONTROL_ERRORS[number]
interface Common {
  v: 1; sender: string; recipient: string; conversation: string
  /** Responses MUST echo the request UUID. It is not a globally unique message/replay key. */
  requestId: string; at: number; expiresAt: number
}
export type DeviceControl = Common & (
  | { type: 'enrollment-result'; ticket: NostrEvent; deviceId: string; name: string; platform: string }
  | { type: 'route-grant' | 'route-grant-result'; deviceId: string; pubkey: string; name?: string }
  | { type: 'route-revoke' | 'route-revoke-result' | 'revoke-request' | 'revoke-result'; deviceId: string }
  | { type: 'list-request' }
  | { type: 'list-result'; session?: string; devices: { deviceId: string; name: string; platform: string; online: boolean }[] }
  | { type: 'exec-request'; session?: string; deviceId: string; command: string; cwd?: string; timeoutMs?: number }
  | { type: 'exec-result'; deviceId: string; status: 'completed' | 'rejected' | 'failed' | 'cancelled'; stdout?: string; stderr?: string; exitCode?: number | null; signal?: string | null; truncated?: boolean; error?: DeviceControlError }
  | { type: 'cancel-request'; session?: string; deviceId: string; targetRequestId: string }
)
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const hex = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const uuid = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(x)
const integer = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0
const text = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max
const keys = (x: Record<string, unknown>, allowed: string[]) => Object.keys(x).every(k => allowed.includes(k))
const common = ['v', 'type', 'sender', 'recipient', 'conversation', 'requestId', 'at', 'expiresAt']
/** Pure structural validation. Receiver freshness is checked separately against actual Date.now(). */
export function parseDeviceControl(input: unknown): DeviceControl | undefined {
  if (!object(input)) return
  const d = input
  if (d.v !== 1 || !hex(d.sender) || !hex(d.recipient) || d.sender === d.recipient || d.conversation !== conversationId([d.sender, d.recipient]) || !uuid(d.requestId) || !integer(d.at) || !integer(d.expiresAt) || d.expiresAt <= d.at || d.expiresAt - d.at > DEVICE_CONTROL_WINDOW_MS) return
  let extra: string[]
  switch (d.type) {
    case 'enrollment-result': {
      extra = ['ticket', 'deviceId', 'name', 'platform']
      const ticket = verifyEnrollmentTicket(d.ticket)
      if (!ticket || ticket.owner !== d.recipient || ticket.agents.includes(d.sender) || !uuid(d.deviceId) || !text(d.name, 64) || !text(d.platform, 32)) return
      break
    }
    case 'route-grant': case 'route-grant-result':
      extra = ['deviceId', 'pubkey', 'name']
      if (!uuid(d.deviceId) || !hex(d.pubkey) || d.pubkey === d.sender || d.pubkey === d.recipient || ('name' in d && (!text(d.name, 64) || /[\x00-\x1f\x7f]/.test(d.name)))) return
      break
    case 'route-revoke': case 'route-revoke-result': case 'revoke-request': case 'revoke-result':
      extra = ['deviceId']; if (!uuid(d.deviceId)) return
      break
    case 'list-request': extra = []; break
    case 'list-result':
      extra = ['devices', 'session']
      if (!Array.isArray(d.devices) || d.devices.length > 16 || !d.devices.every(x => object(x) && keys(x, ['deviceId', 'name', 'platform', 'online']) && uuid(x.deviceId) && text(x.name, 64) && text(x.platform, 32) && typeof x.online === 'boolean')) return
      break
    case 'exec-request':
      extra = ['deviceId', 'command', 'cwd', 'timeoutMs', 'session']
      if (!uuid(d.deviceId) || !text(d.command, 8000) || !d.command.trim() || ('cwd' in d && !text(d.cwd, 1024)) || ('timeoutMs' in d && (!integer(d.timeoutMs) || d.timeoutMs < 1 || d.timeoutMs > 120000))) return
      break
    case 'exec-result':
      extra = ['deviceId', 'status', 'stdout', 'stderr', 'exitCode', 'signal', 'truncated', 'error']
      if (!uuid(d.deviceId) || !['completed', 'rejected', 'failed', 'cancelled'].includes(d.status as string)) return
      if (('stdout' in d && !text(d.stdout, 8000)) || ('stderr' in d && !text(d.stderr, 8000))) return
      if (new TextEncoder().encode((d.stdout ?? '') as string).length + new TextEncoder().encode((d.stderr ?? '') as string).length > 16000) return
      if (('exitCode' in d && d.exitCode !== null && (typeof d.exitCode !== 'number' || !Number.isFinite(d.exitCode))) || ('signal' in d && d.signal !== null && !text(d.signal, 64)) || ('truncated' in d && typeof d.truncated !== 'boolean') || ('error' in d && !DEVICE_CONTROL_ERRORS.includes(d.error as DeviceControlError))) return
      break
    case 'cancel-request':
      extra = ['deviceId', 'targetRequestId', 'session']
      if (!uuid(d.deviceId) || !uuid(d.targetRequestId)) return
      break
    default: return
  }
  if (!keys(d, [...common, ...extra])) return
  if ('session' in d && !uuid(d.session)) return
  // Snapshot caller-owned nested device arrays before an asynchronous send can observe mutations.
  const snapshot = structuredClone(d)
  for (const field of ['requestId', 'deviceId', 'targetRequestId', 'session']) {
    if (typeof snapshot[field] === 'string') snapshot[field] = snapshot[field].toLowerCase()
  }
  if (Array.isArray(snapshot.devices)) for (const dev of snapshot.devices) dev.deviceId = dev.deviceId.toLowerCase()
  return snapshot as unknown as DeviceControl
}
export function deviceControlPart(data: DeviceControl): Part {
  const parsed = parseDeviceControl(data)
  if (!parsed) throw new Error('Invalid device control')
  return { type: DEVICE_CONTROL_PART, data: parsed }
}
export function isDeviceControl(message: { parts?: readonly { type: string }[] }): boolean {
  return !!message.parts?.some(p => p.type === DEVICE_CONTROL_PART)
}
/** Authentication and freshness only, NOT execution permission. Consumers must authorize
 * their configured owner / paired Agent and enforce device/command policy before executing.
 */
export function authenticatedDeviceControl(message: ChatMessage, recipient?: string, now?: number): DeviceControl | undefined {
  if (message.text !== '' || message.group !== undefined || message.system !== undefined || message.replyTo !== undefined || message.parts?.length !== 1) return
  const p = message.parts[0]
  const d = p?.type === DEVICE_CONTROL_PART ? parseDeviceControl((p as { data?: unknown }).data) : undefined
  if (!d || d.sender !== message.author || d.conversation !== message.conversationId || message.participants.length !== 2 || new Set(message.participants).size !== 2 || !message.participants.includes(d.sender) || !message.participants.includes(d.recipient) || (recipient !== undefined && d.recipient !== recipient)) return
  if (now !== undefined && (!integer(now) || d.expiresAt <= now || d.at > now + 2000)) return
  return d
}
/** Pre-lossy raw classification: malformed reserved tags are rejected, never decoded as chat. */
export function validDeviceControlRumor(rumor: Rumor, message: ChatMessage | null): boolean {
  const tags = rumor.tags.filter(t => t[0] === 'friday')
  let reserved = false
  for (const t of tags) {
    reserved ||= typeof t[1] === 'string' && t[1].includes(DEVICE_CONTROL_PART)
    try {
      const e = JSON.parse(t[1]!)
      reserved ||= Array.isArray(e?.parts) && e.parts.some((p: unknown) => object(p) && p.type === DEVICE_CONTROL_PART)
    } catch { /* retain literal malformed marker */ }
  }
  if (!reserved && !message?.parts?.some(p => p.type === DEVICE_CONTROL_PART)) return true
  if (tags.length !== 1 || tags[0]!.length !== 2 || !message || !authenticatedDeviceControl(message)) return false
  // Reject even malformed group/system/reply tags before their lossy projection.
  if (rumor.tags.some(t => ['group', 'friday-system', 'e'].includes(t[0]!))) return false
  const recipients = rumor.tags.filter(t => t[0] === 'p')
  const d = authenticatedDeviceControl(message)!
  if (recipients.length !== 1 || recipients[0]!.length !== 2 || recipients[0]![1] !== d.recipient) return false
  try {
    const e = JSON.parse(tags[0]![1]!)
    return object(e) && keys(e, ['v', 'parts']) && e.v === 1 && Array.isArray(e.parts) && e.parts.length === 1 && object(e.parts[0]) && keys(e.parts[0], ['type', 'data']) && e.parts[0].type === DEVICE_CONTROL_PART && !!parseDeviceControl(e.parts[0].data)
  } catch { return false }
}
