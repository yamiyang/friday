import { Column, component, Image, Row, Textarea, type Node } from '@kinyo/ui'
import { Plus, X } from 'lucide'
import type { ImagePart, Part } from '@friday/schema'
import type { Draft, LocalDraft } from '../lib/drafts'
import { uploadImage } from '../lib/images'
import { palette, themeOf } from '../theme'
import { Alert, IconButton, Line, Rule, Txt } from '../components/ui'

export interface ComposerProps {
  draft: LocalDraft
  status?: Node
  /** Resolve true after durable local acceptance or successful delivery. */
  onSend(text: string, parts?: Part[]): Promise<boolean>
  reply?: { name: string; text: string }
  onCancelReply?(): void
  sendDisabled?: boolean
  maxLength?: number
  placeholder?: string
}

const MAX_PENDING_IMAGES = 4
type PendingImage = {
  key: string
  preview: string
  status: 'uploading' | 'ready' | 'failed'
  part?: ImagePart
}

/** Mount one instance per draft key. Kinyo's editor already ignores Enter during IME input. */
export const Composer = component<ComposerProps>(({ signal, onMount }) => {
  const text = signal('')
  const storageError = signal(false)
  const sending = signal(false)
  const pending = signal<PendingImage[]>([])
  let draft: LocalDraft
  let current: Draft = { text: '', version: null }
  const control = new AbortController()

  function addFiles(files: File[]) {
    const images = files.filter((file) => file.type.startsWith('image/'))
    if (!images.length) return false
    for (const file of images.slice(0, Math.max(0, MAX_PENDING_IMAGES - pending.value.length))) {
      const key = crypto.randomUUID()
      const preview = URL.createObjectURL(file)
      pending.update((list) => [...list, { key, preview, status: 'uploading' }])
      void uploadImage(file, control.signal).then(
        (part) => {
          pending.update((list) =>
            list.map((item) =>
              item.key === key ? { ...item, status: 'ready', part } : item,
            ),
          )
        },
        () => {
          if (control.signal.aborted) return
          pending.update((list) =>
            list.map((item) => (item.key === key ? { ...item, status: 'failed' } : item)),
          )
        },
      )
    }
    return true
  }
  function removeImage(key: string) {
    const removed = pending.value.filter((item) => item.key === key)
    for (const item of removed) URL.revokeObjectURL(item.preview)
    pending.update((list) => list.filter((item) => item.key !== key))
  }
  function pick() {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/png,image/jpeg,image/webp'
    input.multiple = true
    input.addEventListener(
      'change',
      () => {
        addFiles(Array.from(input.files ?? []))
        input.remove()
      },
      { once: true },
    )
    input.click()
  }

  onMount(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (addFiles(Array.from(event.clipboardData?.files ?? []))) event.preventDefault()
    }
    const onDragOver = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    const onDrop = (event: DragEvent) => {
      if (addFiles(Array.from(event.dataTransfer?.files ?? []))) event.preventDefault()
    }
    window.addEventListener('paste', onPaste)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    try {
      current = draft.read()
      text.value = current.text
    } catch {
      storageError.value = true
    }
    // A send may finish after a conversation switch. Clear only the matching revision,
    // including a restored copy in a newer instance of this composer.
    const off = draft.onClear((version) => {
      if (current.version !== version) return
      current = { text: '', version: null }
      text.value = ''
    })
    return () => {
      off()
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
      control.abort()
      for (const item of pending.value) URL.revokeObjectURL(item.preview)
    }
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
    const { sendDisabled, reply } = props
    async function submit() {
      const { text: content, version } = current
      const value = content.trim()
      if (
        sending.value ||
        sendDisabled ||
        pending.value.some((item) => item.status === 'uploading')
      )
        return
      const ready = pending.value.flatMap((item) =>
        item.status === 'ready' && item.part ? [item.part] : [],
      )
      if (!value && !ready.length) return
      sending.value = true
      try {
        const message = value || '[图片]'
        const ok = ready.length
          ? await props.onSend(message, ready)
          : await props.onSend(message)
        if (ok && version !== null) {
          try {
            draft.clearSent(version)
          } catch {
            storageError.value = true
          }
        }
        if (ok) {
          const sent = new Set(
            pending.value.filter((item) => item.status === 'ready').map((item) => item.key),
          )
          for (const item of pending.value)
            if (sent.has(item.key)) URL.revokeObjectURL(item.preview)
          pending.update((list) => list.filter((item) => !sent.has(item.key)))
        }
      } catch {
        // Callers report send failures. Keep the exact draft and permit retry on rejection too.
      } finally {
        sending.value = false
      }
    }
    return (
      <Column className="shrink-0">
        <Rule key="top" />
        {props.status}
        {/* Conditional siblings need keys. Otherwise the editor would remount and lose focus. */}
        {reply && (
          <Row key="reply" className="gap-2 items-center px-4">
            <Line flex={1} size="xs" color={c.muted}>
              {`回复 ${reply.name}：${reply.text}`}
            </Line>
            <IconButton icon={X} size={14} label="取消回复" onClick={props.onCancelReply!} />
          </Row>
        )}
        {storageError.value && (
          <Column key="alert" className="px-4">
            <Alert text="本地草稿保存或读取失败，请勿刷新或关闭页面；草稿不会以明文保存。" />
          </Column>
        )}
        {pending.value.length > 0 && (
          <Row key="images" className="gap-2 items-center px-4 py-1">
            {pending.value.map((item) => (
              <Column key={item.key} className="items-center gap-0.5">
                <Image
                  src={item.preview}
                  width={56}
                  height={56}
                  fit="cover"
                  radius={6}
                  alt="待发送图片"
                />
                <Txt fontSize="xs" muted>
                  {item.status === 'uploading'
                    ? '上传中…'
                    : item.status === 'failed'
                      ? '上传失败'
                      : '已就绪'}
                </Txt>
                <IconButton
                  icon={X}
                  size={12}
                  label="移除图片"
                  onClick={() => removeImage(item.key)}
                />
              </Column>
            ))}
          </Row>
        )}
        <Textarea
          key="entry"
          testId="composer"
          label="消息"
          placeholder={props.placeholder ?? '输入消息，Enter 发送，Shift+Enter 换行'}
          theme={themeOf('composer')}
          maxLength={props.maxLength ?? 12000}
          className="w-full h-[92px]"
          submitOnEnter
          value={text.value}
          onChange={change}
          onSubmit={() => void submit()}
        />
        <Row key="tools" className="gap-1 items-center px-4">
          <IconButton icon={Plus} size={14} label="添加图片" onClick={pick} />
        </Row>
      </Column>
    )
  }
})
