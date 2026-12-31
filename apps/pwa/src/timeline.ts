import type { AgentEvent } from './agent'

export type Tool = {
  type: 'tool'
  id: string
  name: string
  title?: string
  note?: string
  args: Record<string, string>
  status: 'running' | 'approval' | 'done'
  result?: string
  failed?: true
}
export type Part = Tool | { type: 'reasoning' | 'text' | 'system'; text: string }
export type Turn = {
  createdAt: number
  message: string
  parts: Part[]
  thinking: boolean
  error?: string
  /** The agent's explanation of the error. */
  errorText?: string
  retry?: true
  usage?: { used: number; steps: number }
}

export function beginTurn(message: string, createdAt = Math.floor(Date.now() / 1000)): Turn {
  return { createdAt, message, parts: [], thinking: true }
}

// Keep tool output bound to its call even if multiple actions are in flight.
export function progress(turn: Turn, event: AgentEvent): Turn {
  const next = { ...turn, thinking: false }
  switch (event.type) {
    case 'thinking':
      return { ...next, thinking: true }
    case 'done':
      return { ...next, usage: { used: event.used, steps: event.steps } }
    case 'error':
      return {
        ...next,
        error: event.code,
        ...(event.text && { errorText: event.text }),
        ...(event.retry && { retry: event.retry }),
      }
    case 'reasoning':
    case 'system':
    case 'text': {
      const last = turn.parts.at(-1)
      const parts =
        last?.type === event.type
          ? [...turn.parts.slice(0, -1), { ...last, text: last.text + event.text }]
          : [...turn.parts, event]
      // A system message reports ongoing work. The answer is still to come.
      const waiting = event.type === 'system' || (turn.thinking && !event.text.trim())
      return { ...next, parts, thinking: waiting }
    }
    default: {
      const parts = [...turn.parts]
      const index = parts.findIndex((p) => p.type === 'tool' && p.id === event.id)
      const old = parts[index] as Tool | undefined
      const title = ('title' in event && event.title) || old?.title
      const common = {
        type: 'tool' as const,
        id: event.id,
        name: event.name,
        ...(title && { title }),
      }
      const tool: Tool =
        event.type === 'result'
          ? {
              ...common,
              args: old?.args ?? {},
              status: 'done',
              result: event.result,
              ...(event.failed && { failed: true as const }),
            }
          : {
              ...common,
              args: event.args,
              ...(event.note && { note: event.note }),
              status: event.type === 'approval' ? 'approval' : 'running',
            }
      parts[index < 0 ? parts.length : index] = tool
      return { ...next, parts }
    }
  }
}
