import { Column, Row, ScrollView, component, signal } from '@kinyo/ui'
import { ArrowLeft, Square } from 'lucide'
import type { Part, SessionMessage, SessionSummary } from '@friday/schema'
import type { Chat } from '../model'
import { palette, themeOf } from '../theme'
import { Avatar, Button, IconButton, Line, Rule, Txt } from '../components/ui'
import { Input } from '@kinyo/ui'
import { MessageItem } from './MessageItem'
import { sessionColors, showSenderFor } from '../lib/message-style'
import { dark } from '../theme'

const statusLabel: Record<string, string> = {
  idle: '空闲',
  running: '进行中',
  waiting: '等待',
  stopped: '已停止',
  failed: '失败',
}

/** Generic transcript for server-owned sessions. It knows nothing about their transport. */
export const SessionView = component<{ chat: Chat; session: SessionSummary }>(
  ({ signal: local, onMount }) => {
    const messages = local<SessionMessage[]>([])
    const loading = local(true)
    const failed = local(false)
    const text = local('')
    const working = local(false)
    const editing = local(false)
    const title = local('')
    const draft = local('')
    let chat!: Chat
    let session!: SessionSummary
    let control: AbortController | undefined

    async function load() {
      control?.abort()
      const current = new AbortController()
      control = current
      loading.value = true
      failed.value = false
      try {
        messages.value = await chat.unified.read(session.id, current.signal)
      } catch {
        if (!current.signal.aborted) failed.value = true
      } finally {
        if (!current.signal.aborted) loading.value = false
      }
    }
    onMount(() => {
      void load()
      return () => control?.abort()
    })
    async function stop() {
      working.value = true
      try {
        await chat.unified.stop(session.id)
        await load()
      } catch {
        chat.notify('停止失败')
      } finally {
        working.value = false
      }
    }
    async function saveTitle() {
      const value = draft.value.trim()
      if (!value) return
      working.value = true
      try {
        await chat.unified.rename(session.id, value)
        title.value = value
        editing.value = false
        chat.notify('已重命名')
        void chat.unified.refresh()
      } catch {
        chat.notify('重命名失败')
      } finally {
        working.value = false
      }
    }
    async function interject() {
      const value = text.value.trim()
      working.value = true
      try {
        await chat.unified.interject(session.id, value)
        text.value = ''
        await load()
      } catch {
        chat.notify('插话失败')
      } finally {
        working.value = false
      }
    }
    return ({ chat: currentChat, session: currentSession }) => {
      chat = currentChat
      session = currentSession
      const c = palette.value
      const names = session.participants.map((actor) => actor.name).join('、')
      const multi = showSenderFor(session.participants, session.members)
      const colors = multi
        ? sessionColors(
            [
              ...session.participants.map((actor) => actor.id),
              ...session.members.map((member) => member.actorId),
              ...messages.value.map((message) => message.senderId),
            ],
            dark.value ? 'dark' : 'light',
          )
        : undefined
      const status = statusLabel[session.status]!
      return (
        <Column className="flex-1" backgroundColor={c.surface}>
          <Row
            height={55}
            paddingLeft={20}
            paddingRight={20}
            className="gap-2 items-center shrink-0"
          >
            <IconButton icon={ArrowLeft} label="返回" onClick={() => chat.open()} />
            <Avatar
              seed={session.id}
              size={36}
              shape={session.participants.some((actor) => actor.kind === 'agent') ? 'square' : 'circle'}
            />
            <Column className="flex-1 min-w-0">
              <Line size={16} weight={600} role="heading" minWidth={0} flexShrink={1}>
                {title.value || session.title}
              </Line>
              <Line size={12} color={c.muted} minWidth={0} flexShrink={1}>
                {[names, session.goal, status, session.unread ? `${session.unread} 未读` : '']
                  .filter(Boolean)
                  .join(' · ')}
              </Line>
            </Column>
            {session.kind !== 'human' && (
              <Button
                small
                testId="session-rename"
                onClick={() => {
                  draft.value = title.value || session.title
                  editing.value = true
                }}
              >
                重命名
              </Button>
            )}
            <Button small testId="session-stop" onClick={() => void stop()}>
              停止
            </Button>
          </Row>
          {editing.value && (
            <Row className="px-5 pb-3 gap-2 items-center shrink-0">
              <Input
                label="会话名称"
                placeholder="1-80 字"
                theme={themeOf('field')}
                className="flex-1 h-9"
                maxLength={80}
                value={draft.value}
                onChange={(value) => {
                  draft.value = value
                }}
              />
              <Button
                small
                tone="primary"
                testId="session-rename-save"
                disabled={working.value || !draft.value.trim()}
                onClick={() => void saveTitle()}
              >
                保存
              </Button>
              <Button
                small
                testId="session-rename-cancel"
                onClick={() => {
                  editing.value = false
                }}
              >
                取消
              </Button>
            </Row>
          )}
          <Rule />
          <ScrollView className="flex-1 p-4 gap-3" semantics={{ name: '会话记录' }}>
            {loading.value && !messages.value.length && (
              <Txt muted alignSelf="center">
                正在读取会话…
              </Txt>
            )}
            {failed.value && (
              <Row className="gap-2 items-center" alignSelf="center">
                <Txt muted>无法读取会话。</Txt>
                <Button small onClick={() => void load()}>
                  重试
                </Button>
              </Row>
            )}
            {!loading.value && !failed.value && !messages.value.length && (
              <Txt muted alignSelf="center">
                暂无消息
              </Txt>
            )}
            {messages.value.map((message) => (
              <MessageItem
                key={message.id}
                message={{
                  id: message.id,
                  text: message.text,
                  createdAt: Math.floor(message.at / 1000),
                  parts: message.parts as Part[] | undefined,
                }}
                mine={message.senderId === 'self'}
                senderColor={colors?.get(message.senderId)}
                header={
                  multi
                    ? [
                        <Txt key="sender" muted fontSize={11}>
                          {message.senderName}
                          {message.senderId === 'owner' ? '（owner）' : ''}
                        </Txt>,
                      ]
                    : undefined
                }
              />
            ))}
          </ScrollView>
          <Rule />
          <Row className="p-3 gap-2 items-center shrink-0">
            <Input
              label="插话"
              placeholder="以 owner 身份插话"
              theme={themeOf('field')}
              className="flex-1 h-9"
              value={text.value}
              onChange={(value) => {
                text.value = value
              }}
            />
            <Button
              small
              tone="primary"
              testId="session-interject"
              disabled={working.value || !text.value.trim()}
              onClick={() => void interject()}
            >
              插话
            </Button>
          </Row>
        </Column>
      )
    }
  },
)
