import { Column, Row, View, type Children, type Node } from '@kinyo/ui'
import type { ChatMessage } from '@friday/core'
import type { Part } from '@friday/schema'
import type { Memory } from '../lib/memory'
import { Copy, Reply } from 'lucide'
import { clock, previewText } from '../lib/format'
import { palette } from '../theme'
import { Markdown } from '../components/Markdown'
import { IconButton, Txt } from '../components/ui'
import { imageParts } from '../lib/images'
import { MessageImage } from './MessageImage'

export interface MessageItemProps {
  key?: string
  children?: Children
  header?: readonly Node[]
  /** Sender label shown before the timestamp in multi-person sessions. */
  sender?: Node
  pending?: boolean
  message: Pick<ChatMessage, 'id' | 'text' | 'createdAt' | 'replyTo'> & { parts?: Part[] }
  mine: boolean
  replied?: { name: string; text: string }
  onReply?(): void
  onCopy?(): void
  memory?: Memory
  /** Bubble color for multi-person sessions. */
  senderColor?: string
  /** A long answer spans several rows. Together they look like one bubble. */
  first?: boolean
  last?: boolean
}

export function MessageItem({
  key,
  message,
  mine,
  replied,
  onReply,
  onCopy,
  pending,
  children,
  header,
  sender,
  memory,
  senderColor,
  first = true,
  last = true,
}: MessageItemProps) {
  const c = palette.value
  const fill = senderColor ?? (mine ? c.mine : c.bubbleOther)
  const images = imageParts(message.parts)
  const text = message.text === '[图片]' && images.length ? '' : message.text
  const whole = first && last
  const hasHeaderActions = !!header?.length
  const bubble = (
    <Column
      key="bubble"
      flex={whole ? undefined : 1}
      backgroundColor={fill}
      borderRadius={first || last ? 12 : 0}
      className="p-[9px] px-3 gap-1.5"
      paddingTop={first ? 9 : 8}
      paddingBottom={last ? 9 : 0}
    >
      {/* Square off the corners that touch the next or previous row. Offsets start inside the padding. */}
      {!whole && (first || last) && (
        <View
          key="square"
          className="absolute h-3"
          left={-12}
          right={-12}
          top={first ? undefined : -8}
          bottom={first ? 0 : undefined}
          backgroundColor={fill}
        />
      )}
      {message.replyTo && (
        <Row key="quote" className="gap-2">
          <View className="w-0.5 shrink-0" backgroundColor={c.lineStrong} />
          <Txt muted fontSize="xs" flexShrink={1}>
            {replied ? `${replied.name} ${previewText(replied.text, 60)}` : '回复了一条较早的消息'}
          </Txt>
        </Row>
      )}
      <View key="body">
        {children ?? (
          <Column className="gap-1.5">
            {images.length > 0 && (
              <Column key="images" className="gap-1.5">
                {images.map((part) => (
                  <MessageImage key={part.id} part={part} />
                ))}
              </Column>
            )}
            {text && <Markdown key="text" text={text} memory={memory} />}
          </Column>
        )}
      </View>
    </Column>
  )
  const actions = (
    <Row key="actions" className="shrink-0" width={whole ? undefined : 32}>
      {last && onReply && <IconButton icon={Reply} size={14} label="回复" onClick={onReply} />}
      {last && onCopy && <IconButton icon={Copy} size={14} label="复制" onClick={onCopy} />}
    </Row>
  )
  const time = (
    <Txt
      key="time"
      muted
      fontSize="xs"
      marginLeft={4}
      marginRight={4}
    >
      {clock(message.createdAt)}
      {pending && ' · 等待发送'}
    </Txt>
  )
  const meta = (
    <Row key="meta" className="items-center gap-2 shrink-0">
      {sender}
      {time}
    </Row>
  )
  const headerRow = <Row key="actions" className="items-center gap-2 shrink-0">{header}</Row>
  const withHeader = first && (hasHeaderActions || !!sender)
  const body = withHeader ? (
    <Column key="with-header" className="gap-[3px] min-w-0">
      <Row alignSelf="stretch" className="items-center justify-between gap-2">
        {meta}
        {hasHeaderActions && headerRow}
      </Row>
      {bubble}
    </Column>
  ) : (
    bubble
  )
  return (
    <Column key={key} alignItems={mine ? 'end' : 'start'} className="gap-[3px]">
      {first && !withHeader && time}
      <Row key="row" width={whole ? undefined : '92%'} className="max-w-[92%] gap-1 items-end">
        {mine ? [actions, body] : [body, actions]}
      </Row>
    </Column>
  )
}
