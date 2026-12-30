import type { BeingJournal, HostedObservation } from 'friday-being'
export type { BeingJournal, HostedObservation }
export type History = {
  begin(
    session: string,
    message: string,
  ): {
    being?: BeingJournal
    previous: { user: string; assistant: string }[]
    event(event: Record<string, unknown>): void
    finish(event: Record<string, unknown>, answer?: string): void
  }
}

export type StreamEvent =
  | { type: 'thinking' }
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool' | 'approval'; id: string; name: string; args: Record<string, string> }
  | { type: 'result'; id: string; name: string; result: string }

// Local providers can use a short placeholder key. Avoid corrupting ordinary words.
function credential(value: string) {
  if (value.length > 8) return value
  const literal = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp('(?<![a-zA-Z0-9_])' + literal + '(?![a-zA-Z0-9_])', 'g')
}

// Some compatible providers put private reasoning inside content instead of
// dedicated deltas. Keep nested, unclosed or mismatched blocks out of both stores.
function withoutReasoning(value: string) {
  const hidden: string[] = []
  let from = 0
  let output = ''
  for (const match of value.matchAll(/<(\/?)(think|thinking|reasoning|analysis)\b[^<>]*>/gi)) {
    if (!hidden.length) output += value.slice(from, match.index)
    const name = match[2]!.toLowerCase()
    if (!match[1]) hidden.push(name)
    else if (hidden.at(-1) === name) hidden.pop()
    from = match.index + match[0].length
  }
  return hidden.length ? output : output + value.slice(from)
}

export function beginRecording(
  history: History,
  session: string,
  message: string,
  apiKey: string,
  token: string,
) {
  const key = credential(apiKey)
  const redact = (value: string) =>
    value.replaceAll(token, '[redacted]').replaceAll(key, '[redacted]')
  const visible = (value: string) => redact(withoutReasoning(value))
  const turn = history.begin(session, redact(message))

  // A stream can split a secret or a reasoning marker at any byte. Coalesce adjacent
  // text before writing it. The live stream remains incremental and independently bounded.
  let pending = ''
  function flush() {
    const text = visible(pending)
    pending = ''
    if (text.trim()) turn.event({ type: 'text', text })
  }
  return {
    being: turn.being,
    previous: turn.previous,
    visible,
    flush,
    event(event: StreamEvent) {
      if (event.type === 'thinking' || event.type === 'reasoning') return
      if (event.type === 'text') {
        pending += event.text
        return
      }
      flush()
      if (event.type === 'result') {
        turn.event({ ...event, result: redact(event.result) })
      } else {
        const args = Object.fromEntries(
          Object.entries(event.args).map(([k, v]) => [redact(k), redact(v)]),
        )
        turn.event({ ...event, args })
      }
    },
    finish(event: Record<string, unknown>, answer?: string) {
      turn.finish(event, answer)
    },
  }
}
