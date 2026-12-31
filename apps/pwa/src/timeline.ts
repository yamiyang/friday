import type { AgentEvent } from './agent'

export type Tool = {
  type: 'tool'
  id: string
  name: string
  args: Record<string, string>
  status: 'running' | 'approval' | 'done'
  result?: string
  failed?: true
}
export type Part = Tool | { type: 'reasoning' | 'text'; text: string }
export type Turn = {
  createdAt: number
  message: string
  parts: Part[]
  thinking: boolean | 'compacting'
  error?: string
  usage?: { used: number; steps: number }
}

export function beginTurn(message: string): Turn {
  return { createdAt: Math.floor(Date.now() / 1000), message, parts: [], thinking: true }
}

// Keep tool output bound to its call even if multiple actions are in flight.
export function progress(turn: Turn, event: AgentEvent): Turn {
  const next = { ...turn, thinking: false }
  switch (event.type) {
    case 'thinking':
      return { ...next, thinking: true }
    case 'compacting':
      return { ...next, thinking: 'compacting' }
    case 'done':
      return { ...next, usage: { used: event.used, steps: event.steps } }
    case 'error':
      return { ...next, error: event.code }
    case 'reasoning':
    case 'text': {
      const last = turn.parts.at(-1)
      const parts =
        last?.type === event.type
          ? [...turn.parts.slice(0, -1), { ...last, text: last.text + event.text }]
          : [...turn.parts, event]
      return { ...next, parts, thinking: !event.text.trim() && turn.thinking }
    }
    default: {
      const parts = [...turn.parts]
      const index = parts.findIndex((p) => p.type === 'tool' && p.id === event.id)
      const old = parts[index] as Tool | undefined
      const common = { type: 'tool' as const, id: event.id, name: event.name }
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
              status: event.type === 'approval' ? 'approval' : 'running',
            }
      parts[index < 0 ? parts.length : index] = tool
      return { ...next, parts }
    }
  }
}
