import { z } from 'zod'
import { chunks, agentErrorCode } from './agent'
import { postPersonal } from './personal'

// Reconstruct a public request. Private profiles and prior conversations are never serialized.
const memberId = z.union([z.literal('default'), z.uuid()])
const discussion = z
  .object({
    id: z.uuidv4(),
    topic: z.string().trim().min(1).max(3000),
    members: z
      .array(z.object({ id: memberId, role: z.string().trim().max(240) }))
      .min(2)
      .max(5),
    budget: z.int(),
  })
  .refine(
    ({ members, budget }) =>
      new Set(members.map((m) => m.id)).size === members.length &&
      budget >= members.length + 1 &&
      budget <= 2 * members.length + 1,
  )
export type Discussion = z.infer<typeof discussion>

const slot = z.object({
  type: z.enum(['working', 'pass', 'post']),
  stage: z.enum(['proposal', 'review', 'summary']),
  agent: memberId,
  target: memberId.optional(),
  text: z.string().min(1).optional(),
})
const frame = z.union([
  z.object({ type: z.literal('start'), id: z.uuidv4(), budget: z.int() }),
  slot,
  z.object({ type: z.literal('done'), calls: z.int().nonnegative(), used: z.int().nonnegative() }),
  z.object({ type: z.literal('error'), code: z.enum(['FAILED', 'TIMEOUT', 'REVOKED']) }),
])
type Failure =
  | 'INVALID'
  | 'BUSY'
  | 'NETWORK'
  | 'INCOMPLETE'
  | 'STOP'
  | 'FAILED'
  | 'TIMEOUT'
  | 'REVOKED'
export type Slot = z.infer<typeof slot>
export type Timeline = {
  messages: Slot[]
  result?: { type: 'done'; calls: number; used: number } | { type: 'error'; code: Failure }
}

class InvalidFrame extends Error {}
function check(valid: boolean) {
  if (!valid) throw new InvalidFrame()
}

// Proposals and reviews run concurrently within their phase. Match completions by speaker
// and target, keeping the original working order regardless of delivery order.
function merge(input: Discussion, messages: Slot[], event: Slot) {
  const { agent, target, stage, type, text } = event
  const ids = input.members.map((m) => m.id)
  check(
    ids.includes(agent) &&
      (stage === 'review' ? ids.includes(target!) && target !== agent : target === undefined),
  )
  check((type === 'post') === (text !== undefined))
  const index = messages.findIndex(
    (m) => m.agent === agent && m.target === target && m.stage === stage,
  )
  if (type === 'working') {
    check(index === -1 && messages.length < input.budget)
    if (stage === 'proposal') check(messages.length < ids.length)
    else {
      const proposals = messages.slice(0, ids.length)
      check(proposals.length === ids.length && proposals.every((m) => m.type !== 'working'))
      const posted = proposals.filter((m) => m.type === 'post').map((m) => m.agent)
      if (stage === 'summary')
        check(agent === ids[0] && posted.length > 0 && messages.every((m) => m.type !== 'working'))
      else
        check(
          messages.length < input.budget - 1 &&
            posted.includes(agent) &&
            posted.includes(target!) &&
            !messages.some(
              (m) => m.stage === 'summary' || (m.stage === 'review' && m.agent === agent),
            ),
        )
    }
    return [...messages, event]
  }
  check(messages[index]?.type === 'working')
  return messages.map((m, i) => (i === index ? event : m))
}

export async function collaborate(
  plan: Discussion,
  update: (view: Timeline) => void,
  signal: AbortSignal,
): Promise<void> {
  let messages: Slot[] = []
  const fail = (code: Failure) => update({ messages, result: { type: 'error', code } })
  const timeout = AbortSignal.timeout(195000)
  const active = AbortSignal.any([timeout, signal])
  try {
    const input = discussion.parse(plan)
    const res = await postPersonal('collaborate', input, active)
    if (res.status === 429) return fail('BUSY')
    if (res.status === 409) {
      const body: unknown = await res.json().catch(() => null)
      return fail(
        z.object({ error: z.literal('MODEL_REQUIRED') }).safeParse(body).success
          ? 'REVOKED'
          : 'BUSY',
      )
    }
    if (res.status === 401 || res.status === 403) return fail('REVOKED')
    if (!res.ok) return fail('FAILED')
    check(
      res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ===
        'application/x-ndjson',
    )
    let started = false
    function read(line: string) {
      active.throwIfAborted()
      if (!line.trim()) return false
      const event = frame.parse(JSON.parse(line))
      if (event.type === 'start') {
        check(!started && input.id === event.id && input.budget === event.budget)
        started = true
        return false
      }
      check(started)
      if (event.type === 'done' || event.type === 'error') {
        if (event.type === 'done') {
          check(
            event.calls === messages.length &&
              event.calls >= input.members.length &&
              messages.every((m) => m.type !== 'working'),
          )
          check(messages.every((m) => m.type === 'pass') || messages.at(-1)!.stage === 'summary')
        }
        update({ messages, result: event })
        return true
      }
      messages = merge(input, messages, event)
      update({ messages })
      return false
    }
    let rest = ''
    for await (const chunk of chunks(res, active, 2 * 1024 * 1024)) {
      const parts = (rest + chunk).split('\n')
      rest = parts.pop()!
      for (const line of parts) if (read(line)) return
    }
    if (!read(rest)) fail('INCOMPLETE')
  } catch (error) {
    if (signal.aborted) return fail('STOP')
    if (timeout.aborted) return fail('TIMEOUT')
    if (
      error instanceof InvalidFrame ||
      error instanceof z.ZodError ||
      error instanceof SyntaxError ||
      agentErrorCode(error) === 'INVALID_RESPONSE'
    )
      return fail('INVALID')
    fail('NETWORK')
  }
}
