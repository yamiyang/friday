import { z } from 'zod'
import { PartSchema } from '@friday/schema'
import { postPersonal, summary } from '../personal'
const count = z.int().nonnegative()
const message = z.strictObject({
  id: z.uuid(),
  turnId: z.uuid(),
  sessionId: z.uuid(),
  senderId: z.string(),
  content: z.string(),
  createdAt: count,
  status: z.enum(['running', 'waiting', 'completed', 'failed', 'stopped']),
  error: z.string().optional(),
  errorText: z.string().optional(),
  retry: z.literal(true).optional(),
  resume: z.string().optional(),
  parts: z.array(PartSchema).optional(),
})
const before = count.optional()
const item = summary.extend({ title: z.string() })
export type HistoryItem = z.infer<typeof item>
const list = z.object({ items: z.array(item), before })
const active = z.object({
  turnId: z.uuid(),
  userId: z.uuid(),
  messageId: z.uuid(),
  createdAt: count,
})
const page = z.object({ messages: z.array(message), before, active: active.optional() })
const deleted = z.object({ ok: z.literal(true) })
export class HistoryBusy extends Error {}
async function request<T>(body: object, schema: z.ZodType<T>, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(12000)
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await postPersonal('history', body, active)
  if (response.status === 409) throw new HistoryBusy()
  if (!response.ok) throw new Error('History unavailable')
  const result = schema.parse(await response.json())
  active.throwIfAborted()
  return result
}
export function listHistory(agent: string, signal: AbortSignal, before?: number) {
  return request({ agent, op: 'list', before }, list, signal)
}
export function readHistory(agent: string, session: string, signal: AbortSignal, before?: number) {
  return request({ agent, op: 'read', session, before }, page, signal)
}
export function deleteHistory(agent: string, session: string) {
  return request({ agent, op: 'delete', session }, deleted)
}
