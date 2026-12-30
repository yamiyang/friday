import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { postPersonal } from './personal'

const facts = z.object({
  items: z.array(z.object({ id: z.string().min(1), text: z.string().min(1) })),
})
type Operation = { op: 'list' | 'clear' } | { op: 'forget'; id: string }

function LearnedFacts({ agent }: { agent: string }) {
  const [items, setItems] = useState<z.infer<typeof facts>['items']>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'updating' | 'error'>('loading')
  const [confirm, setConfirm] = useState(false)
  const request = useRef<AbortController | undefined>(undefined)
  const run = useCallback(
    async (operation: Operation) => {
      const controller = new AbortController()
      request.current = controller
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)])
      setConfirm(false)
      setStatus(operation.op === 'list' ? 'loading' : 'updating')
      try {
        const response = await postPersonal('memory', { agent, ...operation }, signal)
        if (!response.ok) throw Error()
        const result = facts.parse(await response.json())
        signal.throwIfAborted()
        setItems(result.items)
        setStatus('ready')
      } catch {
        if (!controller.signal.aborted) setStatus('error')
      }
    },
    [agent],
  )
  useEffect(() => {
    void run({ op: 'list' })
    return () => request.current!.abort()
  }, [run])
  if (status === 'loading')
    return (
      <p role="status" className="muted">
        正在读取自动记忆…
      </p>
    )
  if (status === 'error')
    return (
      <div className="personal-heading">
        <span role="alert" className="error">
          暂时无法同步自动记忆。
        </span>
        <button className="btn small" type="button" onClick={() => void run({ op: 'list' })}>
          重新读取
        </button>
      </div>
    )
  if (!items.length) return <p className="muted">暂无自动记忆</p>
  const busy = status === 'updating'
  return (
    <div aria-busy={busy}>
      <ul>
        {items.map(({ id, text }) => (
          <li data-testid="memory-item" key={id}>
            <span>{text}</span>
            <button
              type="button"
              className="btn ghost small"
              data-testid="memory-forget"
              aria-label={'忘记 ' + text}
              disabled={busy}
              onClick={() => void run({ op: 'forget', id })}
            >
              忘记
            </button>
          </li>
        ))}
      </ul>
      {confirm ? (
        <div className="personal-confirm">
          <p>确定清空这个 Agent 的全部自动记忆？手动笔记和聊天记录将保留。</p>
          <div className="row-end">
            <button className="btn small" type="button" onClick={() => setConfirm(false)}>
              取消
            </button>
            <button
              className="btn small danger"
              type="button"
              onClick={() => void run({ op: 'clear' })}
            >
              确认清空
            </button>
          </div>
        </div>
      ) : (
        <div className="row-end">
          <button
            type="button"
            className="btn ghost danger small"
            data-testid="memory-clear"
            disabled={busy}
            onClick={() => setConfirm(true)}
          >
            清空自动记忆
          </button>
        </div>
      )}
    </div>
  )
}

type Props = {
  agent?: string
  enabled: boolean
  onToggle: (enabled: boolean) => void
  assisted: boolean
  onAssist: (enabled: boolean) => void
}
export function AutoMemory({ agent, enabled, onToggle, assisted, onAssist }: Props) {
  const [expanded, setExpanded] = useState(false)
  return (
    <section className="profile-host auto-memory">
      <div className="personal-heading">
        <label>
          <input
            type="checkbox"
            role="switch"
            data-testid="agent-auto-memory"
            checked={enabled}
            onChange={(event) => onToggle(event.target.checked)}
          />
          自动记忆
        </label>
        {agent && (
          <button
            type="button"
            data-testid="memory-list"
            className="btn ghost small"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? '收起自动记忆' : '查看自动记忆'}
          </button>
        )}
      </div>
      <p className="muted">
        {enabled
          ? '记住你说过的称呼和偏好，供这个 Agent 在以后的对话中使用。'
          : '关闭后停止学习和使用自动记忆，已有条目会保留。'}
      </p>
      {enabled && (
        <>
          <label className="auto-assist">
            <input
              type="checkbox"
              role="switch"
              data-testid="agent-model-memory"
              checked={assisted}
              onChange={(event) => onAssist(event.target.checked)}
            />
            模型辅助提炼
          </label>
          <p className="muted">
            {assisted
              ? '本机未识别出偏好时，仅把符合条件的当前消息额外发给模型一次，可能产生费用。'
              : '目前仅在本机提炼，不额外调用模型。开启后，部分消息会额外调用一次模型，可能产生费用。'}
          </p>
        </>
      )}
      {agent && expanded && <LearnedFacts key={agent} agent={agent} />}
    </section>
  )
}
