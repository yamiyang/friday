import type { ChatMessage, Part, TurnIds } from '@friday/schema'
import type { AgentEvent } from './agent'

export type Approval = {
  id: string
  name: string
  args: Record<string, string>
  title?: string
  note?: string
}
export type Exchange = {
  user: ChatMessage
  answer: ChatMessage
  approval?: Approval
  acted?: boolean
}

export function beginTurn(
  sessionId: string,
  senderId: string,
  content: string,
  ids: TurnIds = {
    turnId: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    messageId: crypto.randomUUID(),
    createdAt: Math.floor(Date.now() / 1000),
  },
  parts?: Part[],
): Exchange {
  const common = { sessionId, turnId: ids.turnId, createdAt: ids.createdAt }
  return {
    user: {
      ...common,
      id: ids.userId,
      senderId: 'self',
      content,
      status: 'completed',
      ...(parts?.length && { parts }),
    },
    answer: { ...common, id: ids.messageId, senderId, content: '', status: 'running' },
  }
}

// Only the message and control channels change the exchange. A completed reply replaces its draft.
export function progress(current: Exchange, event: AgentEvent): Exchange {
  const { user, answer, acted } = current
  switch (event.type) {
    case 'start':
      return beginTurn(user.sessionId, answer.senderId, user.content, event, user.parts)
    case 'approval':
      return { ...current, approval: event, answer: { ...answer, status: 'waiting' } }
    case 'tool':
    case 'result':
    case 'reset':
      return { user, answer: { ...answer, status: 'running', content: '' }, acted: true }
    case 'text':
      return { ...current, answer: { ...answer, content: answer.content + event.text } }
    case 'done':
      return {
        user,
        answer: {
          ...answer,
          status: 'completed',
          content: 'output' in event ? event.output : answer.content,
        },
      }
    case 'error':
      return {
        user,
        answer: {
          ...answer,
          content: '',
          status: event.code === 'STOP' ? 'stopped' : 'failed',
          error: event.code,
          ...(event.text && { errorText: event.text }),
          ...(event.retry && { retry: true }),
          ...(event.resume && { resume: event.resume }),
          ...(acted && !event.text && { errorText: '操作可能已执行。请先检查结果。' }),
        },
      }
    default:
      return current
  }
}
