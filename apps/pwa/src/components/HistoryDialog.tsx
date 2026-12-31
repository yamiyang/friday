import { scene } from '../muser/scene'
import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide'
import { deleteHistory, HistoryBusy, listHistory, type HistoryItem } from '../history'
import { listTime, previewText } from '../lib/format'
import { Dialog } from './Dialog'
import { Icon } from './Icon'
import './history.css'

interface Props {
  agent: string
  current?: string
  now: Date
  onSelect(session: string): void
  onDeleted(session: string): void
  onClose(): void
}

export function HistoryDialog({ agent, current, now, onSelect, onDeleted, onClose }: Props) {
  const [items, setItems] = useState<HistoryItem[]>([])
  const [before, setBefore] = useState<number>()
  const [request, load] = useState<{ before?: number }>({})
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed' | 'deleting'>('loading')

  useEffect(() => {
    const control = new AbortController()
    setStatus('loading')
    void listHistory(agent, control.signal, request.before).then(
      (page) => {
        setItems((old) => [...old, ...page.items])
        setBefore(page.before)
        setStatus('ready')
      },
      () => {
        if (!control.signal.aborted) setStatus('failed')
      },
    )
    return () => control.abort()
  }, [agent, request])

  async function remove(item: HistoryItem) {
    setStatus('deleting')
    try {
      await deleteHistory(agent, item.session)
      setItems((old) => old.filter((entry) => entry.session !== item.session))
      onDeleted(item.session)
    } finally {
      setStatus('ready')
    }
  }
  return <History {...{ current, now, onSelect, onClose, status, items, before, load, remove }} />
}
type HistoryProps = Pick<Props, 'current' | 'now' | 'onSelect' | 'onClose'> & {
  status: 'loading' | 'ready' | 'failed' | 'deleting'
  items: HistoryItem[]
  before?: number
  load: (page: { before?: number }) => void
  remove: (item: HistoryItem) => Promise<void>
}
const History = scene<HistoryProps, { confirm?: HistoryItem; failure: string }>(
  () => ({ failure: '' }),
  (
    { current, now, onSelect, onClose, status, items, before, load, remove },
    { confirm, failure },
    patch,
  ) => {
    const deleting = status === 'deleting'
    async function discard(item: HistoryItem) {
      patch({ failure: '' })
      try {
        await remove(item)
        patch({ confirm: undefined })
      } catch (error) {
        patch({
          failure:
            error instanceof HistoryBusy
              ? '这段对话正在生成回复，请稍后再删除。'
              : '删除失败，请稍后重试。',
        })
      }
    }
    return (
      <Dialog
        title="历史对话"
        onClose={() => {
          if (!deleting) onClose()
        }}
        busy={deleting || status === 'loading'}
      >
        {confirm ? (
          <div className="personal-confirm">
            <p>
              确定删除「{confirm.title}」的全部消息和模型上下文？Being
              的长期记忆将保留。此操作无法撤销。
            </p>
            {failure && (
              <p className="error" role="alert">
                {failure}
              </p>
            )}
            <div className="row-end">
              <button
                type="button"
                className="btn"
                disabled={deleting}
                onClick={() => patch({ confirm: undefined })}
              >
                取消
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={deleting}
                onClick={() => void discard(confirm)}
              >
                确认删除
              </button>
            </div>
          </div>
        ) : (
          <div className="personal-list history-list" data-muser="history">
            {items.length > 0 && (
              <ul>
                {items.map((item) => (
                  <li key={item.session}>
                    <button
                      type="button"
                      className="personal-contact"
                      data-testid="history-item"
                      aria-current={item.session === current}
                      onClick={() => onSelect(item.session)}
                    >
                      <span>
                        <strong>{previewText(item.title)}</strong>
                        {item.preview !== item.title && <small>{previewText(item.preview)}</small>}
                      </span>
                      <small>{listTime(item.updatedAt, now)}</small>
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      data-testid="history-delete"
                      aria-label={'删除对话 ' + item.title}
                      disabled={status === 'loading'}
                      onClick={() => {
                        patch({ failure: '', confirm: item })
                      }}
                    >
                      <Icon icon={Trash2} size={16} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {status === 'loading' && (
              <p className="muted" role="status">
                正在读取历史对话…
              </p>
            )}
            {status === 'failed' && (
              <div className="row-center">
                <span role="alert">无法读取历史对话。</span>
                <button className="btn small" onClick={() => load({ before })}>
                  重试
                </button>
              </div>
            )}
            {status === 'ready' && !items.length && before === undefined && (
              <p className="muted">暂无历史对话</p>
            )}
            {status === 'ready' && before !== undefined && (
              <button className="btn ghost small load-more" onClick={() => load({ before })}>
                更早的对话
              </button>
            )}
          </div>
        )}
      </Dialog>
    )
  },
)
