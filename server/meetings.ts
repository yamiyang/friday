import type { ServerResponse } from 'node:http'
import { reply } from '../apps/bridge/src/index'
import { roundtable, type Meeting } from '../apps/bridge/src/roundtable'

type Provider = { baseURL: string; model: string; apiKey: string }
type Live = { paired: boolean; control: AbortController }

// Keep in-flight work separate from direct conversations. A dropped HTTP stream
// must also stop the provider calls and any yet-to-be-scheduled reviews.
export function meetings(transport: typeof fetch, limit: number, timeout: number) {
  const active = new Map<string, Live>()
  const recent: string[] = []
  let cursor = 0
  async function run(
    owner: string,
    paired: boolean,
    meeting: Meeting,
    provider: Provider,
    res: ServerResponse,
  ) {
    const key = owner + ':' + meeting.id
    if (active.has(owner) || recent.includes(key))
      return reply(res, 409, { error: 'MEETING_CONFLICT' })
    if (active.size >= limit) return reply(res, 429, { error: 'MEETING_LIMIT' })
    recent[cursor] = key
    cursor = (cursor + 1) % 512
    const control = new AbortController()
    const { signal } = control
    active.set(owner, { paired, control })
    const disconnect = () => control.abort('DISCONNECTED')
    const timer = setTimeout(() => control.abort('TIMEOUT'), timeout)
    res.once('close', disconnect)
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'x-accel-buffering': 'no',
    })
    function send(event: object) {
      signal.throwIfAborted()
      res.write(JSON.stringify(event) + '\n')
    }
    try {
      send({ type: 'start', id: meeting.id, budget: meeting.budget })
      const { model, baseURL, apiKey } = provider
      await roundtable(meeting, { model, baseURL, apiKey }, transport, signal, send)
    } catch {
      if (!res.destroyed)
        res.write(JSON.stringify({ type: 'error', code: signal.reason ?? 'FAILED' }) + '\n')
    } finally {
      clearTimeout(timer)
      res.off('close', disconnect)
      active.delete(owner)
      res.end()
    }
  }
  return {
    run,
    invalidate(owner: string) {
      active.get(owner)?.control.abort('REVOKED')
    },
    sync(bound?: string) {
      for (const [owner, entry] of active)
        if (entry.paired !== (owner === bound)) entry.control.abort('REVOKED')
    },
    close() {
      for (const entry of active.values()) entry.control.abort('REVOKED')
    },
  }
}
