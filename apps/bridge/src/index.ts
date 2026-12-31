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
  maxBytes?: number
  idleMs?: number
  turnMs?: number
}

const line = (value: object) => JSON.stringify(value) + '\n'

// One connection carries an opaque event stream. History is a write-only sink.
export function createBridge({
  send,
  history,
  apiKey,
  token,
  maxBytes = 1048576,
  idleMs = 45000,
  turnMs = 180000,
}: Options) {
  const active = new Map<string, Promise<void>>()
  async function stream(session: string, message: string, res: ServerResponse) {
    let log
    try {
      log = beginRecording(history, session, message, apiKey, token)
    } catch {
      return reply(res, 503, { error: 'HISTORY_UNAVAILABLE' })
    }
    const control = new AbortController()
    const { signal } = control
    const closed = () => control.abort('DISCONNECTED')
    res.once('close', closed)
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'x-accel-buffering': 'no',
    })
    const deadline = setTimeout(() => control.abort('TIMEOUT'), turnMs)
    let hasTool = false,
      bytes = 0
    const watchIdle = () =>
      setTimeout(() => control.abort(hasTool ? 'STREAM_IDLE_TOOL' : 'STREAM_IDLE'), idleMs)
    let idle: ReturnType<typeof setTimeout> | undefined = watchIdle()
    let terminal: Success | Failure = { type: 'error', code: 'RUN_FAILED' }
    let answer: string | undefined
    try {
      const response = await send(
        session,
        message,
        (event) => {
          signal.throwIfAborted()
          const data = line(event)
          bytes += Buffer.byteLength(data)
          if (bytes > maxBytes) control.abort('OUTPUT_LIMIT')
          signal.throwIfAborted()
          if ('id' in event) hasTool = true
          clearTimeout(idle)
          // Human input is bounded by the turn deadline, not model inactivity.
          idle = event.type === 'approval' ? undefined : watchIdle()
          try {
            log.event(event)
          } catch {
            control.abort('HISTORY_UNAVAILABLE')
          }
          signal.throwIfAborted()
          res.write(data)
        },
        signal,
      )
      if (response.type === 'error') terminal = response
      else {
        answer = log.visible(response.output)
        terminal = answer.trim()
          ? { type: 'done', used: response.used, steps: response.steps }
          : { type: 'error', code: 'EMPTY_RESPONSE' }
      }
    } catch {
      // Never expose exception bodies or credentials.
    } finally {
      clearTimeout(idle)
      clearTimeout(deadline)
      res.off('close', closed)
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
    if (!res.destroyed) res.end(line(terminal))
  }
  return {
    busySession: (session: string) => active.has(session),
    drained: () => Promise.all(active.values()),
    async run(session: string, message: string, res: ServerResponse) {
      const request = stream(session, message, res)
      active.set(session, request)
      try {
        await request
      } finally {
        active.delete(session)
      }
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
