import { Column, mot, Row, Textarea, type Node } from 'motmot'
import { Send, Square, X } from 'lucide'
import type { Draft, LocalDraft } from '../lib/drafts'
import { palette, themeOf } from '../theme'
import { Alert, IconButton, Line, Rule } from '../components/ui'

export interface ComposerProps {
  draft: LocalDraft
  status?: Node
  /** Resolve true after durable local acceptance or successful delivery. */
  onSend(text: string): Promise<boolean>
  reply?: { name: string; text: string }
  onCancelReply(): void
  onStop?(): void
  sendDisabled?: boolean
  maxLength?: number
}

/** Mount one instance per draft key. Motmot's editor already ignores Enter during IME input. */
export const Composer = mot<ComposerProps>(({ signal, onMount }) => {
  const text = signal('')
  const storageError = signal(false)
  const sending = signal(false)
  let draft: LocalDraft
  let current: Draft = { text: '', version: null }

  onMount(() => {
    try {
      current = draft.read()
      text.value = current.text
    } catch {
      storageError.value = true
    }
    // A send may finish after a conversation switch. Clear only the matching revision,
    // including a restored copy in a newer instance of this composer.
    return draft.onClear((version) => {
      if (current.version !== version) return
      current = { text: '', version: null }
      text.value = ''
    })
  })
  function change(value: string) {
    text.value = value
    current = { text: value, version: null }
    try {
      // Synchronous encryption + localStorage write on every input event: reload needs no flush.
      current = draft.write(value)
      storageError.value = false
    } catch {
      // Never log sensitive data/errors and never fall back to plaintext.
      storageError.value = true
    }
  }

  return (props) => {
    draft = props.draft
    const c = palette.value
    const { onStop, sendDisabled, reply } = props
    async function submit() {
      const { text: content, version } = current
      const value = content.trim()
      if (!value || sending.value || onStop || sendDisabled) return
      sending.value = true
      try {
        const ok = await props.onSend(value)
        if (ok && version !== null) {
          try {
            draft.clearSent(version)
          } catch {
            storageError.value = true
          }
        }
      } catch {
        // Callers report send failures. Keep the exact draft and permit retry on rejection too.
      } finally {
        sending.value = false
      }
    }
    const blocked = sending.value || sendDisabled || !text.value.trim()
    return (
      <Column className="shrink-0" backgroundColor={props.status ? c.bg : undefined}>
        <Rule key="top" />
        {props.status}
        <Column key="input" className="p-3 px-4 gap-2" paddingTop={props.status ? 2 : 12}>
          {/* Conditional siblings need keys. Otherwise the editor would remount and lose focus. */}
          {reply && (
            <Row key="reply" className="gap-2 items-center">
              <Line flex={1} size={12} color={c.muted}>
                {`回复 ${reply.name}：${reply.text}`}
              </Line>
              <IconButton icon={X} size={14} label="取消回复" onClick={props.onCancelReply} />
            </Row>
          )}
          {storageError.value && (
            <Alert
              key="alert"
              text="本地草稿保存或读取失败，请勿刷新或关闭页面；草稿不会以明文保存。"
            />
          )}
          <Row key="entry" className="gap-2 items-end">
            <Textarea
              testId="composer"
              label="消息"
              placeholder="输入消息，Enter 发送，Shift+Enter 换行"
              theme={themeOf('field')}
              maxLength={props.maxLength ?? 12000}
              className="flex-1 h-[78px]"
              submitOnEnter
              value={text.value}
              onChange={change}
              onSubmit={() => void submit()}
            />
            <IconButton
              icon={onStop ? Square : Send}
              label={onStop ? '停止生成' : '发送'}
              color={c.fg}
              width={40}
              height={40}
              disabled={!onStop && blocked}
              onClick={onStop ?? (() => void submit())}
            />
          </Row>
        </Column>
      </Column>
    )
  }
})
