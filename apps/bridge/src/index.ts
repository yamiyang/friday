import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Part, TurnIds } from '../../../packages/schema/src/message'
import { redactor, withoutReasoning, type History, type StreamEvent } from './recording'

type Failure = { type: 'error'; code: string; text?: string; retry?: true; resume?: string }
type Success = { type: 'done'; output: string }
export type Sender = (
  session: string,
  message: string,
  emit: (event: StreamEvent) => void,
  signal: AbortSignal,
  ids: TurnIds,
  parts?: readonly Part[],
) => Promise<Failure | Success>
type Options = { send: Sender; history: History; token: string; apiKey: string }
type Active = {
  ids: TurnIds
  draft: string
  approval?: StreamEvent
  listeners: Map<ServerResponse, () => void>
  control: AbortController
  done: Promise<void>
}
const line = (value: object) => JSON.stringify(value) + '\n'
function follow(turn: Active, res: ServerResponse) {
  res.writeHead(200, {
    'content-type': 'application/x-ndjson; charset=utf-8',
    'x-accel-buffering': 'no',
  })
  res.write(line({ type: 'start', ...turn.ids }))
  if (turn.draft) res.write(line({ type: 'text', text: turn.draft }))
  if (turn.approval) res.write(line(turn.approval))
  const leave = () => turn.listeners.delete(res)
  turn.listeners.set(res, leave)
  res.once('close', leave)
}

// A reader can detach without affecting execution. Retain only the visible draft and pending control.
export function createBridge({ send, history, apiKey, token }: Options) {
  const active = new Map<string, Active>()
  const redact = redactor(apiKey, token)
  async function run(
    session: string,
    message: string,
    res: ServerResponse | TurnIds,
    requestId?: string,
    parts?: readonly Part[],
  ) {
    const ids =
      'turnId' in res
        ? res
        : {
            turnId: requestId ?? randomUUID(),
            userId: randomUUID(),
            messageId: randomUUID(),
            createdAt: Math.floor(Date.now() / 1000),
          }
    let log
    try {
      log = parts?.length
        ? history.begin(session, redact(message), ids, parts)
        : history.begin(session, redact(message), ids)
    } catch {
      if ('turnId' in res) throw Error('HISTORY_UNAVAILABLE')
      return reply(res, 503, { error: 'HISTORY_UNAVAILABLE' })
    }
    let ended!: () => void
    const turn: Active = {
      ids,
      draft: '',
      listeners: new Map(),
      control: new AbortController(),
      done: new Promise<void>((resolve) => {
        ended = resolve
      }),
    }
    const { signal } = turn.control
    const publish = (value: object) => {
      const payload = line(value)
      for (const listener of turn.listeners.keys()) listener.write(payload)
    }
    let raw = ''
    const emit = (event: StreamEvent) => {
      signal.throwIfAborted()
      if (event.type === 'text') {
        raw += event.text
        const next = redact(withoutReasoning(raw.replace(/<[^<>]*$/, '')))
        if (!next.startsWith(turn.draft)) {
          turn.draft = ''
          publish({ type: 'reset' })
        }
        if (next !== turn.draft) publish({ type: 'text', text: next.slice(turn.draft.length) })
        turn.draft = next
      } else if (event.type === 'approval') {
        turn.approval = event
        publish(event)
      } else if (
        event.type === 'tool' ||
        event.type === 'thinking' ||
        event.type === 'system' ||
        event.type === 'result'
      ) {
        if (raw || turn.approval) publish({ type: 'reset' })
        raw = turn.draft = ''
        turn.approval = undefined
      }
    }
    active.set(session, turn)
    if (!('turnId' in res)) follow(turn, res)
    let terminal: Success | Failure = { type: 'error', code: 'RUN_FAILED' }
    try {
      const response = parts?.length
        ? await send(session, message, emit, signal, ids, parts)
        : await send(session, message, emit, signal, ids)
      if (response.type === 'error')
        terminal = { ...response, ...(response.text && { text: redact(response.text) }) }
      else {
        const output = redact(withoutReasoning(response.output))
        terminal = output.trim()
          ? { type: 'done', output }
          : { type: 'error', code: 'EMPTY_RESPONSE' }
      }
    } catch {
      /* Never forward exception bodies. */
    }
    if (signal.aborted) terminal = { type: 'error', code: signal.reason }
    try {
      log.finish(terminal, terminal.type === 'done' ? terminal.output : undefined)
    } catch {
      terminal = { type: 'error', code: 'HISTORY_UNAVAILABLE' }
    }
    const tail = line(terminal)
    for (const [listener, leave] of turn.listeners) {
      listener.off('close', leave)
      if (!listener.destroyed) listener.end(tail)
    }
    turn.listeners.clear()
    active.delete(session)
    ended()
  }
  return {
    run,
    busySession: (session: string) => active.has(session),
    busy: () => active.size > 0,
    active: (session: string) => active.get(session)?.ids,
    drained: () => Promise.all(Array.from(active.values(), (turn) => turn.done)),
    stop(session: string) {
      const turn = active.get(session)
      if (!turn) return false
      turn.control.abort('STOP')
      return true
    },
    abortAll() {
      for (const turn of active.values()) turn.control.abort('DISCONNECTED')
    },
    decided(session: string) {
      const turn = active.get(session)
      if (!turn) return
      turn.approval = undefined
      turn.draft = ''
      for (const listener of turn.listeners.keys()) listener.write(line({ type: 'reset' }))
    },
    attach(session: string, res: ServerResponse) {
      const turn = active.get(session)
      if (!turn) return false
      follow(turn, res)
      return true
    },
  }
}
export function reply(res: ServerResponse, status: number, body: object) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

export async function readBody(req: IncomingMessage, limit = 65536) {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > limit) {
      req.resume()
      return
    }
    chunks.push(chunk)
  }
  const value: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
  )
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error()
  return value as Record<string, unknown>
}
export function uuid(input: unknown): input is string {
  return (
    typeof input === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input)
  )
}
