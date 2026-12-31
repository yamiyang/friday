import { z } from 'zod'
import { postPersonal, summary } from './personal'

// History is display data, never a stream of actions to replay.
const count = z.int().nonnegative()
const storedTurn = z.object({
  message: z.string(),
  createdAt: count,
  thinking: z.literal(false),
  parts: z.array(
    z.discriminatedUnion('type', [
      z.object({ type: z.enum(['text', 'system']), text: z.string() }),
      z.object({
        type: z.literal('tool'),
        id: z.string(),
        name: z.string(),
        title: z.string().optional(),
        args: z.record(z.string(), z.string()),
        status: z.literal('done'),
        result: z.string(),
        failed: z.literal(true).optional(),
      }),
    ]),
  ),
  error: z.string().optional(),
  errorText: z.string().optional(),
  retry: z.literal(true).optional(),
  usage: z.object({ used: count, steps: count }).optional(),
})
const before = count.optional()
const item = summary.extend({ title: z.string() })
export type HistoryItem = z.infer<typeof item>
const list = z.object({ items: z.array(item), before })
const active = z.object({ message: z.string(), createdAt: count })
const page = z.object({ turns: z.array(storedTurn), before, active: active.optional() })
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
