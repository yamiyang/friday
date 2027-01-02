import { Column, component, Row } from '@kinyo/ui'
import { Trash2 } from 'lucide'
import { deleteHistory, HistoryBusy, listHistory, type HistoryItem } from './history'
import { listTime, previewText } from '../lib/format'
import type { Chat } from '../model'
import { palette } from '../theme'
import { Dialog } from '../components/Dialog'
import { Alert, Button, IconButton, Line, Tap, Txt } from '../components/ui'

export const HistoryDialog = component<{ chat: Chat; onClose: () => void }>(({ signal, onMount }) => {
  const items = signal<HistoryItem[]>([])
  const before = signal<number | undefined>(undefined)
  const status = signal<'loading' | 'ready' | 'failed' | 'deleting'>('loading')
  const confirm = signal<HistoryItem | undefined>(undefined)
  const failure = signal('')
  const control = new AbortController()
  let agent = ''

  function load() {
    status.value = 'loading'
    void listHistory(agent, control.signal, before.value).then(
      (page) => {
        items.update((old) => [...old, ...page.items])
        before.value = page.before
        status.value = 'ready'
      },
      () => {
        if (!control.signal.aborted) status.value = 'failed'
      },
    )
  }
  onMount(() => {
    load()
    return () => control.abort()
  })

  return ({ chat, onClose }) => {
    agent = chat.selected.value!
    const now = new Date()
    const history = chat.conversations.historyFor(agent, chat.latest(agent))
    const deleting = status.value === 'deleting'
    async function remove(item: HistoryItem) {
      status.value = 'deleting'
      failure.value = ''
      try {
        await deleteHistory(agent, item.session)
        items.update((old) => old.filter((entry) => entry.session !== item.session))
        confirm.value = undefined
        history.forget(item.session)
        try {
          chat.direct.draft(agent + '/' + item.session).write('')
        } catch {
          chat.notify('对话已删除，无法清除本地草稿。')
        }
      } catch (error) {
        failure.value =
          error instanceof HistoryBusy
            ? '这段对话正在生成回复，请稍后再删除。'
            : '删除失败，请稍后重试。'
      } finally {
        status.value = 'ready'
      }
    }
    function select(session: string) {
      onClose()
      if (session !== history.session) history.load(session)
    }
    const target = confirm.value
    return (
      <Dialog
        title="历史对话"
        onClose={() => {
          if (!deleting) onClose()
        }}
      >
        {target ? (
          <Column key="confirm" className="gap-3">
            <Txt key="question">
              确定删除「{target.title}」的全部消息和模型上下文？Being
              的长期记忆将保留。此操作无法撤销。
            </Txt>
            {failure.value && <Alert key="failure" text={failure.value} />}
            <Row key="actions" className="gap-2 justify-end">
              <Button
                disabled={deleting}
                onClick={() => {
                  confirm.value = undefined
                }}
              >
                取消
              </Button>
              <Button tone="danger" disabled={deleting} onClick={() => void remove(target)}>
                确认删除
              </Button>
            </Row>
          </Column>
        ) : (
          <Column key="list" className="gap-1.5">
            {items.value.map((item) => {
              const title = previewText(item.title)
              return (
                <Row key={item.session} className="gap-1 items-center">
                  <Tap
                    label={title}
                    flex={1}
                    borderRadius={8}
                    backgroundColor={
                      item.session === history.session ? palette.value.hover : undefined
                    }
                    onClick={() => select(item.session)}
                  >
                    <Row className="p-[9px] gap-2 items-center">
                      <Column className="flex-1">
                        <Line weight={500}>{title}</Line>
                        {item.preview !== item.title && (
                          <Line size="xs" color={palette.value.muted}>
                            {previewText(item.preview)}
                          </Line>
                        )}
                      </Column>
                      <Txt muted fontSize="xs" flexShrink={0}>
                        {listTime(item.updatedAt, now)}
                      </Txt>
                    </Row>
                  </Tap>
                  <IconButton
                    icon={Trash2}
                    size={16}
                    label={'删除对话 ' + item.title}
                    disabled={status.value === 'loading'}
                    onClick={() => {
                      failure.value = ''
                      confirm.value = item
                    }}
                  />
                </Row>
              )
            })}
            {status.value === 'loading' && (
              <Txt key="loading" muted>
                正在读取历史对话…
              </Txt>
            )}
            {status.value === 'failed' && (
              <Row key="failed" className="gap-2.5 items-center">
                <Alert text="无法读取历史对话。" />
                <Button small onClick={load}>
                  重试
                </Button>
              </Row>
            )}
            {status.value === 'ready' && !items.value.length && before.value === undefined && (
              <Txt key="empty" muted>
                暂无历史对话
              </Txt>
            )}
            {status.value === 'ready' && before.value !== undefined && (
              <Button key="more" small tone="ghost" onClick={load}>
                更早的对话
              </Button>
            )}
          </Column>
        )}
      </Dialog>
    )
  }
})
