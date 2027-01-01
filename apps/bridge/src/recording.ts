import type { Part, TurnIds } from '../../../packages/schema/src/message'
export type History = {
  begin(
    session: string,
    message: string,
    ids: TurnIds,
    parts?: readonly Part[],
  ): {
    finish(event: Record<string, unknown>, answer?: string): void
  }
}

export type StreamEvent =
  | { type: 'thinking' }
  | { type: 'text' | 'reasoning' | 'system'; text: string }
  | {
      type: 'tool' | 'approval'
      id: string
      name: string
      args: Record<string, string>
      title?: string
      note?: string
    }
  | { type: 'result'; id: string; name: string; result: string; failed?: true }

export function redactor(apiKey: string, token: string) {
  const literal = apiKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const key =
    apiKey.length > 8
      ? apiKey
      : apiKey
        ? new RegExp('(?<![a-zA-Z0-9_])' + literal + '(?![a-zA-Z0-9_])', 'g')
        : undefined
  return (value: string) =>
    key
      ? value.replaceAll(token, '[redacted]').replaceAll(key, '[redacted]')
      : value.replaceAll(token, '[redacted]')
}

// A provider can embed hidden tags in ordinary output. Never persist a partial block.
export function withoutReasoning(value: string) {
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
