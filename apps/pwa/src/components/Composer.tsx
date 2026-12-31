import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { Send, Square } from 'lucide'
import type { Draft, LocalDraft } from '../lib/drafts'
import { Icon } from './Icon'

export interface ComposerProps {
  draft: LocalDraft
  /** Resolve true after durable local acceptance or successful delivery. */
  onSend(text: string): Promise<boolean>
  reply?: { name: string; text: string }
  onCancelReply(): void
  onStop?(): void
  sendDisabled?: boolean
  maxLength?: number
}

export function Composer(props: ComposerProps) {
  return <DraftComposer key={props.draft.key} {...props} />
}

function DraftComposer({
  onSend,
  reply,
  onCancelReply,
  draft,
  onStop,
  sendDisabled,
  maxLength = 12000,
}: ComposerProps) {
  const [initial] = useState(() => {
    try {
      return { draft: draft.read(), error: false }
    } catch {
      return { draft: { text: '', version: null }, error: true }
    }
  })
  const [text, setText] = useState(initial.draft.text)
  const [storageError, setStorageError] = useState(initial.error)
  const [sending, setSending] = useState(false)
  const current = useRef<Draft>(initial.draft)
  const pending = useRef(false)
  const composing = useRef(false)

  // A send may finish after a conversation switch. Clear only the matching revision,
  // including a restored copy in a newer instance of this composer.
  useEffect(
    () =>
      draft.onClear((version) => {
        if (current.current.version !== version) return
        current.current = { text: '', version: null }
        setText('')
      }),
    [draft],
  )

  const change = (value: string) => {
    setText(value)
    current.current = { text: value, version: null }
    try {
      // Synchronous encryption + localStorage write on every input event: reload needs no flush.
      current.current = draft.write(value)
      setStorageError(false)
    } catch {
      // Never log sensitive data/errors and never fall back to plaintext.
      setStorageError(true)
    }
  }

  const submit = async () => {
    const { text, version } = current.current
    const value = text.trim()
    if (!value || pending.current || composing.current || onStop || sendDisabled) return
    pending.current = true
    setSending(true)
    try {
      const ok = await onSend(value)
      if (ok && version !== null) {
        try {
          draft.clearSent(version)
        } catch {
          setStorageError(true)
        }
      }
    } catch {
      // Callers report send failures. Keep the exact draft and permit retry on rejection too.
    } finally {
      pending.current = false
      setSending(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Safari can report the confirming Enter with isComposing=false but keyCode 229.
    const ime = composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229
    if (e.key === 'Enter' && !e.shiftKey && !ime) {
      e.preventDefault()
      void submit()
    }
  }

  return (
    <div className="composer">
      {reply && (
        <div className="composer-reply">
          <span>
            回复 <strong>{reply.name}</strong>：{reply.text}
          </span>
          <button type="button" className="icon-btn" aria-label="取消回复" onClick={onCancelReply}>
            ✕
          </button>
        </div>
      )}
      {storageError && (
        <div role="alert">本地草稿保存或读取失败，请勿刷新或关闭页面；草稿不会以明文保存。</div>
      )}
      <div className="composer-image-actions">
        <button
          type="button"
          className="icon-btn"
          aria-label={onStop ? '停止生成' : '发送'}
          disabled={!onStop && (sending || sendDisabled || !text.trim())}
          onClick={onStop ?? (() => void submit())}
        >
          <Icon icon={onStop ? Square : Send} />
        </button>
      </div>
      <textarea
        placeholder="输入消息，Enter 发送，Shift+Enter 换行"
        aria-label="消息"
        aria-busy={sending || Boolean(onStop) || Boolean(sendDisabled)}
        data-testid="composer"
        maxLength={maxLength}
        value={text}
        onChange={(e) => change(e.target.value)}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={() => {
          composing.current = false
        }}
        onKeyDown={onKeyDown}
      />
    </div>
  )
}
