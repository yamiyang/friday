import type { ChatMessage } from '@friday/core'
import { Copy, Reply } from 'lucide'
import { clock, previewText } from '../lib/format'
import type { OptionsReplyHandler } from '../lib/options'
import { Icon } from './Icon'
import { Avatar } from './Avatar'
import { Markdown } from './Markdown'
import type { ReactNode } from 'react'

export interface MessageItemProps {
  children?: ReactNode
  pending?: boolean
  message: Pick<ChatMessage, 'id' | 'text' | 'createdAt' | 'replyTo'>
  mine: boolean
  /** Shown above the bubble in group chats. */
  author?: string
  authorSeed?: string
  replied?: { name: string; text: string }
  onReply?(): void
  onCopy?(): void
  onOptionsReply?: OptionsReplyHandler
}

export function MessageItem({
  message,
  mine,
  author,
  authorSeed,
  replied,
  onReply,
  onCopy,
  pending,
  onOptionsReply,
  children,
}: MessageItemProps) {
  return (
    <div className={mine ? 'msg mine' : 'msg'} data-id={message.id}>
      {author && (
        <div className="msg-author">
          {authorSeed && <Avatar seed={authorSeed} size={20} />}
          {author}
        </div>
      )}
      <div className="msg-line">
        <div className="msg-content">
          <time className="msg-time" dateTime={new Date(message.createdAt * 1000).toISOString()}>
            {clock(message.createdAt)}
            {pending && <span aria-label="等待发送"> · 等待发送</span>}
          </time>
          <div className="bubble">
            {message.replyTo && (
              <div className="quote">
                {replied ? (
                  <>
                    <strong>{replied.name}</strong> {previewText(replied.text, 60)}
                  </>
                ) : (
                  '回复了一条较早的消息'
                )}
              </div>
            )}
            {children ?? (
              <Markdown text={message.text} onOptionsReply={mine ? undefined : onOptionsReply} />
            )}
          </div>
        </div>
        <div className="msg-actions">
          {onReply && (
            <button
              type="button"
              className="icon-btn"
              aria-label="回复"
              title="回复"
              onClick={onReply}
            >
              <Icon icon={Reply} />
            </button>
          )}
          {onCopy && (
            <button
              type="button"
              className="icon-btn"
              aria-label="复制"
              title="复制"
              onClick={onCopy}
            >
              <Icon icon={Copy} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
