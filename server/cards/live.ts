import type { LiveExecution } from '../../packages/schema/src/execution'
import type { TurnIds } from '../../packages/schema/src/message'
import type { StreamEvent } from '../../apps/bridge/src/recording'

// One bounded projection per active reply, never an event log.
export function liveProjection(
  ids: TurnIds,
  redact: (value: string) => string,
  push: (snapshot: LiveExecution) => void,
) {
  const snapshot: LiveExecution = {
    turnId: ids.turnId,
    messageId: ids.messageId,
    revision: 0,
    calls: 0,
    recent: [],
    detail: '',
    truncated: false,
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let tail = ''
  function send() {
    clearTimeout(timer)
    timer = undefined
    snapshot.revision++
    push({ ...snapshot, recent: [...snapshot.recent] })
  }
  return {
    close: () => clearTimeout(timer),
    event(e: StreamEvent) {
      if (e.type === 'reasoning' || e.type === 'system') {
        if (e.type === 'system') tail = ''
        tail += e.text
        snapshot.truncated ||= tail.length > 2000
        tail = tail.slice(-2000)
        snapshot.detail = redact(tail).slice(-2000)
        timer ??= setTimeout(send, 200)
        return
      }
      if (e.type === 'text') return
      tail = snapshot.detail = ''
      snapshot.truncated = false
      if (e.type === 'tool' || e.type === 'approval') {
        if (e.type === 'tool') snapshot.calls++
        snapshot.recent = [
          ...snapshot.recent.filter((item) => item.id !== e.id),
          {
            id: e.id,
            name: redact(e.title ?? e.name).slice(0, 100),
            status: e.type === 'approval' ? '等待授权' : '执行中',
          },
        ].slice(-5)
      }
      if (e.type === 'result')
        snapshot.recent = snapshot.recent.map((item) =>
          item.id === e.id ? { ...item, status: e.failed ? '失败' : '已完成' } : item,
        )
      send()
    },
  }
}
