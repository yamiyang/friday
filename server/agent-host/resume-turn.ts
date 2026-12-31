import { setTimeout as wait } from 'node:timers/promises'
import type { Reply } from 'friday-being/client'
import { RESUMABLE_ERRORS, RESUME_TASK_MESSAGE } from '../../packages/schema/src/index'

type Notice = { type: 'system'; text: string }

// A later attempt may have done no work itself even though a previous one ran tools.
export function recovery(reply: Reply, acted: boolean) {
  if (reply.type === 'error' && (acted || !reply.retry) && RESUMABLE_ERRORS.has(reply.code)) {
    const { retry, ...failure } = reply
    return { ...failure, resume: RESUME_TASK_MESSAGE }
  }
  return reply
}

/**
 * Continue a task when the model provider failed in a way that may clear on another turn.
 * The Being keeps the conversation, so a follow-up message picks up what was already done.
 */
export async function resumeTurn(
  send: (message: string, signal: AbortSignal) => Promise<Reply>,
  message: string,
  emit: (event: Notice) => void,
  signal: AbortSignal,
  options: { attempts?: number; delayMs?: number } = {},
): Promise<Reply> {
  const attempts = options.attempts ?? 1
  const delayMs = options.delayMs ?? 300
  let current = message
  for (let attempt = 0; ; attempt++) {
    const reply = await send(current, signal)
    if (
      reply.type !== 'error' ||
      !RESUMABLE_ERRORS.has(reply.code) ||
      attempt >= attempts ||
      signal.aborted
    )
      return reply
    emit({ type: 'system', text: '模型服务暂时异常，正在自动继续任务…' })
    await wait(delayMs, undefined, { signal }).catch(() => undefined)
    if (signal.aborted) return reply
    current = RESUME_TASK_MESSAGE
  }
}
