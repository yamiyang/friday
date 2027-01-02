import { component, Image, signal } from '@kinyo/ui'
import type { ImagePart } from '@friday/schema'
import { fetchImage } from '../lib/images'
import { Txt } from '../components/ui'

/** Decrypts one image from the Chat service and paints it without persistent browser storage. */
export const MessageImage = component<{ part: ImagePart }>(({ onMount }) => {
  const bitmap = signal<ImageBitmap | undefined>(undefined)
  const failed = signal(false)
  let part: ImagePart
  onMount(() => {
    const control = new AbortController()
    void fetchImage(part, control.signal).then(
      (value) => {
        if (control.signal.aborted) {
          value.close()
          return
        }
        bitmap.value = value
      },
      () => {
        if (!control.signal.aborted) failed.value = true
      },
    )
    return () => {
      control.abort()
      bitmap.value?.close()
    }
  })
  return (props) => {
    part = props.part
    const scale = Math.min(1, 280 / part.width, 320 / part.height)
    const width = Math.max(1, Math.round(part.width * scale))
    const height = Math.max(1, Math.round(part.height * scale))
    if (bitmap.value)
      return (
        <Image
          src={bitmap.value}
          width={width}
          height={height}
          radius={8}
          fit="contain"
          alt="图片"
          semantics={{ role: 'img', name: '图片' }}
        />
      )
    return (
      <Txt muted fontSize="xs">
        {failed.value ? '[图片]' : '图片加载中…'}
      </Txt>
    )
  }
})
