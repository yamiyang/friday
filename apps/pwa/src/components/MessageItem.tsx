import { Column, Row, View, type Children } from 'motmot'
import type { ChatMessage } from '@friday/core'
import { Copy, Reply } from 'lucide'
import { clock, previewText } from '../lib/format'
import { palette } from '../theme'
import { Markdown } from './Markdown'
import { IconButton, Txt } from './ui'

export interface MessageItemProps {
  key?: string
  children?: Children
  pending?: boolean
  message: Pick<ChatMessage, 'id' | 'text' | 'createdAt' | 'replyTo'>
  mine: boolean
  replied?: { name: string; text: string }
  onReply?(): void
  onCopy?(): void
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
}: MessageItemProps) {
  const c = palette.value
  const bubble = (
    <Column
      key="bubble"
      backgroundColor={mine ? c.mine : c.bg}
      borderRadius={12}
      padding={9}
      paddingLeft={12}
      paddingRight={12}
      gap={6}
    >
      {message.replyTo && (
        <Row gap={8}>
          <View width={2} flexShrink={0} backgroundColor={c.lineStrong} />
          <Txt muted fontSize={12} flexShrink={1}>
            {replied ? `${replied.name} ${previewText(replied.text, 60)}` : '回复了一条较早的消息'}
          </Txt>
        </Row>
      )}
      {children || <Markdown text={message.text} />}
    </Column>
  )
  const actions = (
    <Row key="actions" flexShrink={0}>
      {onReply && <IconButton icon={Reply} size={14} label="回复" onClick={onReply} />}
      {onCopy && <IconButton icon={Copy} size={14} label="复制" onClick={onCopy} />}
    </Row>
  )
  return (
    <Column key={key} alignItems={mine ? 'end' : 'start'} gap={3}>
      <Txt muted fontSize={11} marginLeft={4} marginRight={4}>
        {clock(message.createdAt)}
        {pending && ' · 等待发送'}
      </Txt>
      <Row maxWidth="92%" gap={4} alignItems="end">
        {mine ? [actions, bubble] : [bubble, actions]}
      </Row>
    </Column>
  )
}
