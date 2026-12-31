import { Column, Row, View, type Children } from 'motmot'
import type { ChatMessage } from '@friday/core'
import type { Memory } from '../lib/memory'
import { Copy, Reply } from 'lucide'
import { clock, previewText } from '../lib/format'
import { palette } from '../theme'
import { Markdown } from '../components/Markdown'
import { IconButton, Txt } from '../components/ui'

export interface MessageItemProps {
  key?: string
  children?: Children
  pending?: boolean
  message: Pick<ChatMessage, 'id' | 'text' | 'createdAt' | 'replyTo'>
  mine: boolean
  replied?: { name: string; text: string }
  onReply?(): void
  onCopy?(): void
  memory?: Memory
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
  memory,
  first = true,
  last = true,
}: MessageItemProps) {
  const c = palette.value
  const fill = mine ? c.mine : c.bg
  const whole = first && last
  const bubble = (
    <Column
      key="bubble"
      flex={whole ? undefined : 1}
      backgroundColor={fill}
      borderRadius={first || last ? 12 : 0}
      padding={9}
      paddingTop={first ? 9 : 8}
      paddingBottom={last ? 9 : 0}
      paddingLeft={12}
      paddingRight={12}
      gap={6}
    >
      {/* Square off the corners that touch the next or previous row. Offsets start inside the padding. */}
      {!whole && (first || last) && (
        <View
          key="square"
          position="absolute"
          left={-12}
          right={-12}
          top={first ? undefined : -8}
          bottom={first ? 0 : undefined}
          height={12}
          backgroundColor={fill}
        />
      )}
      {message.replyTo && (
        <Row key="quote" gap={8}>
          <View width={2} flexShrink={0} backgroundColor={c.lineStrong} />
          <Txt muted fontSize={12} flexShrink={1}>
            {replied ? `${replied.name} ${previewText(replied.text, 60)}` : '回复了一条较早的消息'}
          </Txt>
        </Row>
      )}
      <View key="body">{children ?? <Markdown text={message.text} memory={memory} />}</View>
    </Column>
  )
  const actions = (
    <Row key="actions" flexShrink={0} width={whole ? undefined : 32}>
      {last && onReply && <IconButton icon={Reply} size={14} label="回复" onClick={onReply} />}
      {last && onCopy && <IconButton icon={Copy} size={14} label="复制" onClick={onCopy} />}
    </Row>
  )
  return (
    <Column key={key} alignItems={mine ? 'end' : 'start'} gap={3}>
      {first && (
        <Txt key="time" muted fontSize={11} marginLeft={4} marginRight={4}>
          {clock(message.createdAt)}
          {pending && ' · 等待发送'}
        </Txt>
      )}
      <Row key="row" width={whole ? undefined : '92%'} maxWidth="92%" gap={4} alignItems="end">
        {mine ? [actions, bubble] : [bubble, actions]}
      </Row>
    </Column>
  )
}
