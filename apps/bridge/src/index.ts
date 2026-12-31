import type { IncomingMessage, ServerResponse } from 'node:http'
import { beginRecording, type History, type StreamEvent } from './recording'

// The sender explains its own failures. A code without text comes from this connection.
type Failure = { type: 'error'; code: string; text?: string; retry?: true }
type Success = { type: 'done'; steps: number; used: number }
export type Sender = (
  session: string,
  message: string,
  emit: (event: StreamEvent) => void,
  signal: AbortSignal,
) => Promise<Failure | (Success & { output: string })>
type Options = {
  send: Sender
  history: History
  token: string
  apiKey: string
}
type Active = {
  message: string
  createdAt: number
  events: StreamEvent[]
  listeners: Map<ServerResponse, () => void>
  control: AbortController
  done: Promise<void>
}

const line = (value: object) => JSON.stringify(value) + '\n'

// One turn runs on the host, independent of the connection that asked for it.
// Any connection may follow its events from the start, and a lost connection
// only detaches that reader. Only an explicit stop, eviction or failed history stops it.
export function createBridge({ send, history, apiKey, token }: Options) {
  const active = new Map<string, Active>()
  async function stream(session: string, message: string, res: ServerResponse) {
    let log
    try {
      log = beginRecording(history, session, message, apiKey, token)
    } catch {
      return reply(res, 503, { error: 'HISTORY_UNAVAILABLE' })
    }
    const control = new AbortController()
    const { signal } = control
    const listeners = new Map<ServerResponse, () => void>()
    const events: StreamEvent[] = []
    let ended!: () => void
    const done = new Promise<void>((resolve) => {
      ended = resolve
    })
    const turn: Active = {
      message,
      createdAt: Math.floor(Date.now() / 1000),
      events,
      listeners,
      control,
      done,
    }
    const publish = (payload: string) => {
      for (const listener of listeners.keys()) listener.write(payload)
    }
    const emit = (event: StreamEvent) => {
      signal.throwIfAborted()
      try {
        log.event(event)
      } catch {
        control.abort('HISTORY_UNAVAILABLE')
      }
      signal.throwIfAborted()
      events.push(event)
      publish(line(event))
    }
    const follow = (listener: ServerResponse) => {
      const leave = () => listeners.delete(listener)
      listeners.set(listener, leave)
      listener.once('close', leave)
    }
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'x-accel-buffering': 'no',
    })
    follow(res)
    active.set(session, turn)
    let terminal: Success | Failure = { type: 'error', code: 'RUN_FAILED' }
    let answer: string | undefined
    try {
      const response = await send(session, message, emit, signal)
      if (response.type === 'error') terminal = response
      else {
        answer = log.visible(response.output)
        terminal = answer.trim()
          ? { type: 'done', used: response.used, steps: response.steps }
          : { type: 'error', code: 'EMPTY_RESPONSE' }
      }
    } catch {
      // Never expose exception bodies or credentials.
    }
    try {
      log.flush()
    } catch {
      control.abort('HISTORY_UNAVAILABLE')
    }
    if (signal.aborted) terminal = { type: 'error', code: signal.reason }
    try {
      log.finish(terminal, terminal.type === 'done' ? answer : undefined)
    } catch {
      terminal = { type: 'error', code: 'HISTORY_UNAVAILABLE' }
    }
    const tail = line(terminal)
    for (const [listener, leave] of listeners) {
      listener.off('close', leave)
      if (!listener.destroyed) listener.end(tail)
    }
    listeners.clear()
    active.delete(session)
    ended()
  }
  return {
    busySession: (session: string) => active.has(session),
    busy: () => active.size > 0,
    active: (session: string) => {
      const turn = active.get(session)
      return turn && { message: turn.message, createdAt: turn.createdAt }
    },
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
    /** Follow a running turn from its beginning. Returns false when nothing is running. */
    attach(session: string, res: ServerResponse) {
      const turn = active.get(session)
      if (!turn) return false
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'x-accel-buffering': 'no',
      })
      for (const event of turn.events) res.write(line(event))
      const leave = () => turn.listeners.delete(res)
      turn.listeners.set(res, leave)
      res.once('close', leave)
      return true
    },
    async run(session: string, message: string, res: ServerResponse) {
      await stream(session, message, res)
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
