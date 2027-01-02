import { Column, Input, component, Row, View } from '@kinyo/ui'
import {
  Activity,
  ArrowLeft,
  History,
  LayoutTemplate,
  Settings,
  Square,
  SquarePen,
  Users,
} from 'lucide'
import type { DirectState } from '../direct'
import type { Part } from '@friday/schema'
import { dayLabel, shortNpub } from '../lib/format'
import type { LocalDraft } from '../lib/drafts'
import { claimImages, estimateImageHeight, imageParts } from '../lib/images'
import type { Chat } from '../model'
import { agentSeed } from '../personal'
import { dark, narrow, palette, themeOf } from '../theme'
import { Answer } from './Thread'
import { Cards, pagesOf } from '../cards/host/Cards'
import type { MessagePosition } from '../cards/host/message'
import { Composer } from './Composer'
import { ConsentCard } from '../controls/ConsentCard'
import { MessageItem } from './MessageItem'
import { sessionColors } from '../lib/message-style'
import { MessageList, type Item } from './MessageList'
import { Alert, Avatar, Button, IconButton, Line, Rule, Txt } from '../components/ui'

export const PAGE_SIZE = 50
const MESSAGE_GAP = 16

type Message = DirectState['peers'][number]['messages'][number]

/** Rough heights for rows that were never laid out. A real height replaces them on sight. */
const textHeight = (text: string) =>
  22 * text.split('\n').reduce((n, s) => n + 1 + s.length / 50, 0)
/** Key its row by the message below. A key made from the date would survive at the top of an
 *  older page, and the list would hold that row in place instead of the text being read. */
function Day({ label }: { label: string }) {
  const line = palette.value.line
  return (
    <Row className="gap-3 items-center mt-2">
      <View className="flex-1 h-[1px]" backgroundColor={line} />
      <Txt muted fontSize="xs">
        {label}
      </Txt>
      <View className="flex-1 h-[1px]" backgroundColor={line} />
    </Row>
  )
}

const Request = component<{ add: (name?: string) => void }>(({ signal }) => {
  const name = signal('')
  return ({ add }) => {
    const c = palette.value
    return (
      <Column className="shrink-0">
        <Column className="p-3 px-5 gap-2" backgroundColor={c.warnSoft}>
          <Txt fontSize="sm" fontWeight={600}>
            对方不在你的联系人中。
          </Txt>
          <Txt fontSize="sm">确认认识对方后再添加；不要打开可疑链接，也不要透露密钥或助记词。</Txt>
          <Row className="gap-2 items-center">
            <Input
              label="备注名"
              placeholder="备注名（可选）"
              theme={themeOf('field')}
              className="flex-1 h-9"
              value={name.value}
              onChange={(value) => {
                name.value = value
              }}
            />
            <Button
              small
              tone="primary"
              testId="accept"
              onClick={() => add(name.value.trim() || undefined)}
            >
              添加为联系人
            </Button>
          </Row>
        </Column>
        <Rule />
      </Column>
    )
  }
})

export const ChatView = component<{ chat: Chat; id: string; session?: string }>(({ signal, ref }) => {
  const limit = signal(PAGE_SIZE)
  const replyTo = signal<Message | undefined>(undefined)
  const list = ref()
  let draft: LocalDraft | undefined
  let draftKey: string | undefined

  return ({ chat, id, session }) => {
    const c = palette.value
    const now = new Date()
    const { conversations, direct, notify } = chat
    const peer = chat.peerOf()
    const profile = chat.profileOf()
    const agent = chat.agents().find((a) => a.id === id)
    const sessionId = session ?? 'default'
    const peerSession = peer?.sessions?.find((item) => item.id === sessionId)
    const title = peer
      ? sessionId !== 'default' && peerSession
        ? `${peer.name} · ${peerSession.title}`
        : peer.name
      : agent!.name
    const link = chat.link()
    const boards = chat.boardsOf(id)
    const thread = conversations.threads.value[id]
    const local = peer ? [] : (thread?.messages ?? [])
    const history = profile && conversations.historyFor(id, chat.latest(id), session)
    const composerSession = (history && history.session) ?? chat.latest(id)
    const stop = !peer && thread?.busy ? () => conversations.stop(id) : undefined
    const restoring = !!history?.read && !local.length
    const allPeerMessages = peer?.messages ?? []
    const messages = peer
      ? allPeerMessages.filter((m) => (m.session ?? 'default') === sessionId).slice(-limit.value)
      : []
    const byId = new Map(messages.map((m) => [m.id, m]))

    // Keep drafts written before the first Agent entered the roster.
    const nextKey = peer
      ? sessionId === 'default'
        ? id
        : id + '/' + sessionId
      : history?.session
        ? id + '/' + history.session
        : id === 'default'
          ? 'agent'
          : id
    if (!draft || nextKey !== draftKey) {
      draftKey = nextKey
      draft = direct.draft(nextKey)
    }

    const nameOf = (mine: boolean) => (mine ? '我' : title)
    const copy = (text: string) =>
      void navigator.clipboard.writeText(text).then(
        () => notify('已复制'),
        () => notify('复制失败'),
      )
    const toEnd = () => requestAnimationFrame(() => list.current?.scrollToEnd())
    async function send(text: string, parts?: Part[]) {
      if (!peer) {
        const sent = await chat.ask(text, parts)
        toEnd()
        return sent
      }
      try {
        if (parts?.length) {
          if (sessionId === 'default') await direct.send(id, text, replyTo.value?.id, parts)
          else await direct.send(id, text, replyTo.value?.id, parts, sessionId)
          void claimImages(imageParts(parts).map((part) => part.id))
        } else if (sessionId === 'default') await direct.send(id, text, replyTo.value?.id)
        else await direct.send(id, text, replyTo.value?.id, undefined, sessionId)
        replyTo.value = undefined
        toEnd()
        return true
      } catch {
        notify('发送失败，请重试')
        return false
      }
    }
    async function accept(name?: string) {
      try {
        await direct.add(id, name)
        notify('已添加为联系人')
      } catch {
        notify('无法接受请求')
      }
    }
    const reply = replyTo.value
    const more = peer
      ? allPeerMessages.filter((m) => (m.session ?? 'default') === sessionId).length > limit.value
      : history?.before !== undefined && !history.read

    const row = (key: string, render: Item['render'], more?: Partial<Item>): Item => ({
      key,
      render,
      estimate: () => 32,
      ...more,
    })
    const items: Item[] = []
    if (history?.read === 'loading')
      items.push(
        // As tall as the button it replaces, so the text below does not move.
        row('loading', () => (
          <Column height={32} justifyContent="center">
            <Txt muted alignSelf="center">
              正在读取历史消息…
            </Txt>
          </Column>
        )),
      )
    if (history?.read === 'failed')
      items.push(
        row('failed', () => (
          <Row className="gap-2.5 items-center" alignSelf="center">
            <Alert text="无法读取历史消息。" />
            <Button small disabled={!!stop} onClick={history.older}>
              重试
            </Button>
          </Row>
        )),
      )
    if (more)
      items.push(
        row('more', () => (
          <Button
            small
            tone="ghost"
            alignSelf="center"
            disabled={!!stop}
            onClick={() => (peer ? limit.update((n) => n + PAGE_SIZE) : history!.older())}
          >
            加载更早的消息
          </Button>
        )),
      )
    if (peer && !messages.length)
      items.push(
        row('empty', () => (
          <Column className="p-6 gap-1 items-center">
            <Txt muted>消息经过端到端加密，只有会话成员可以阅读。</Txt>
            <Txt muted>发一句问候开始聊天吧。</Txt>
          </Column>
        )),
      )
    messages.forEach((m, i) => {
      const day = dayLabel(m.time / 1000, now)
      const previous = messages[i - 1]
      if (!previous || dayLabel(previous.time / 1000, now) !== day)
        items.push(row('day:' + m.id, () => <Day label={day} />))
      items.push(
        row(
          m.id,
          (memory) => {
            const replied = m.replyTo ? byId.get(m.replyTo) : undefined
            return (
              <MessageItem
                message={{ ...m, createdAt: m.time / 1000 }}
                mine={m.mine}
                pending={m.pending}
                replied={replied && { name: nameOf(replied.mine), text: replied.text }}
                onReply={() => {
                  replyTo.value = m
                }}
                onCopy={() => copy(m.text)}
                memory={memory}
              >
                {m.consent ? (
                  <ConsentCard
                    request={m.consent}
                    from={title}
                    known={!peer!.request}
                    decide={(allow) => direct.decide(id, m.id, allow)}
                  />
                ) : undefined}
              </MessageItem>
            )
          },
          {
            gap: MESSAGE_GAP,
            marker: m.mine,
            markerText: m.text,
            estimate: () =>
              m.consent ? 330 : 60 + textHeight(m.text) + estimateImageHeight(m.parts),
          },
        ),
      )
    })
    if (!restoring && !peer && !local.length)
      items.push(
        row('empty', () => {
          const missing = !!profile && !!link && !link.info.model
          return (
            <Column className="p-6 gap-3 items-center">
              <Txt muted>
                {link
                  ? missing
                    ? `配置模型后即可与 ${title} 对话。`
                    : `已连接 ${link.info.name}，发一条消息开始对话。`
                  : '连接自己的 Friday Being，开始对话。'}
              </Txt>
              {(!link || missing) && (
                <Button small tone="primary" testId="connect" onClick={() => chat.settings()}>
                  {missing ? '配置模型' : '连接 Being'}
                </Button>
              )}
            </Column>
          )
        }),
      )
    const otherSenders = new Set(local.map((message) => message.senderId).filter((id) => id !== 'self' && id !== 'owner'))
    const multi = otherSenders.size > 1
    const colors = multi
      ? sessionColors(
          [...new Set([...local.map((message) => message.senderId), ...otherSenders])],
          dark.value ? 'dark' : 'light',
        )
      : undefined
    local.forEach((message, i) => {
      const { id: key, createdAt, senderId, status, content } = message
      const day = dayLabel(createdAt, now)
      if (!i || dayLabel(local[i - 1]!.createdAt, now) !== day)
        items.push(row('day:' + key, () => <Day label={day} />))
      const mine = senderId === 'self'
      items.push(
        row(
          key,
          (memory) => {
            const slot = (position: MessagePosition) =>
              profile && chat.messageCards(id, message, position)
            return (
              <Column className="gap-1">
                {slot('before')}
                <MessageItem
                  mine={mine}
                  message={{ id: key, createdAt, text: content, parts: message.parts }}
                  header={slot('header')}
                  sender={
                    multi ? (
                      <Txt key="sender" muted fontSize="xs">
                        {senderId === 'self'
                          ? '我'
                          : (chat.agents().find((agent) => agent.id === senderId)?.name ??
                            senderId)}
                      </Txt>
                    ) : undefined
                  }
                  senderColor={colors?.get(senderId)}
                  onCopy={content ? () => copy(content) : undefined}
                  memory={memory}
                >
                  {mine ? undefined : (
                    <Answer
                      message={message}
                      approval={status === 'waiting' ? thread!.approval : undefined}
                      memory={memory}
                      vote={(action, allow) => conversations.vote(id, link!, action, allow)}
                      reuse={(resume) => void send(resume ?? local[i - 1]!.content)}
                      stop={stop}
                      reply={send}
                    />
                  )}
                </MessageItem>
                {slot('after')}
              </Column>
            )
          },
          {
            gap: MESSAGE_GAP,
            marker: mine,
            markerText: content || '[图片]',
            pinned: status === 'running' || status === 'waiting',
            estimate: () => 60 + textHeight(content) + estimateImageHeight(message.parts),
          },
        ),
      )
    })

    return (
      <Column className="flex-1" backgroundColor={c.surface}>
        <Row
          // With the line on top of the pane, the header ends level with that of the sidebar.
          height={narrow.value ? 56 : 55}
          paddingLeft={narrow.value ? 8 : 20}
          paddingRight={narrow.value ? 8 : 20}
          className="gap-2 items-center shrink-0"
        >
          {narrow.value && (
            <IconButton key="back" icon={ArrowLeft} label="返回" onClick={() => chat.open()} />
          )}
          <Avatar key="avatar" seed={peer ? id : agentSeed(id)} size={36} shape={peer ? 'circle' : 'square'} />
          <Column key="title" className="flex-1">
            <Row className="gap-2 items-center">
              <Line key="name" size="md" weight={600} role="heading" minWidth={0} flexShrink={1}>
                {title}
              </Line>
              <Cards key="cards" boards={boards} slot="name.right" />
            </Row>
            <Row className="gap-1 items-center">
              {stop && (
                <IconButton
                  key="stop"
                  icon={Square}
                  label="停止生成"
                  color={c.err}
                  size={12}
                  width={20}
                  height={20}
                  onClick={stop}
                />
              )}
              <Line
                key="status"
                size="xs"
                color={stop ? c.ok : c.muted}
                minWidth={0}
                flexShrink={1}
              >
                {peer
                  ? sessionId === 'default'
                    ? `ID: ${shortNpub(id)} · 端到端加密`
                    : `${peerSession?.title ?? '会话'} · 端到端加密`
                  : stop
                    ? '正在处理…'
                    : link
                      ? profile
                        ? '已连接'
                        : (link.info.model ?? '已连接')
                      : '未连接'}
              </Line>
            </Row>
          </Column>
          <Row key="actions" className="gap-0.5 shrink-0">
            {profile && (
              <IconButton
                key="contacts"
                icon={Users}
                label="Being 联系人"
                onClick={() => chat.show('Being 联系人')}
              />
            )}
            {pagesOf(boards).length > 0 && (
              <IconButton
                key="panel"
                icon={Activity}
                label="主页"
                onClick={() => chat.show('主页')}
              />
            )}
            {history && (
              <IconButton
                key="history"
                icon={History}
                label="历史对话"
                disabled={!!stop || history.read === 'loading'}
                onClick={() => chat.show('历史对话')}
              />
            )}
            {(peer || (!peer && link)) && (
              <IconButton
                key="new"
                icon={SquarePen}
                label="新对话"
                onClick={() => (peer ? chat.newDirectSession(id) : chat.newPersonalSession(id))}
              />
            )}
            {(profile || peer?.boards) && (
              <IconButton key="cards" icon={LayoutTemplate} label="卡片" onClick={chat.editCards} />
            )}
            <IconButton
              key="settings"
              icon={Settings}
              label={peer ? '联系人信息' : 'Being 设置'}
              onClick={chat.settings}
            />
          </Row>
        </Row>
        <Rule />
        {peer?.request && <Request key="request" add={(name) => void accept(name)} />}
        <MessageList key={'messages:' + (history?.session ?? '')} list={list} items={items} />
        {!restoring && !profile && <Cards key="cards" boards={boards} slot="composer.top" />}
        {!restoring && !peer?.request && (
          <Composer
            key={draft.key}
            status={
              profile &&
              chat.composerCard({
                key: JSON.stringify([
                  'composer-status',
                  id,
                  composerSession,
                  !!stop,
                  chat.panel.value === 'Being 设置',
                ]),
                agent: id,
                session: composerSession,
                model: link?.info.model,
                onBody: () => chat.preferences('agents', id),
              })
            }
            draft={draft}
            maxLength={profile ? 4096 : 12000}
            sendDisabled={!!stop || history?.read === 'loading'}
            reply={reply && { name: nameOf(reply.mine), text: reply.text.slice(0, 80) }}
            onCancelReply={() => {
              replyTo.value = undefined
            }}
            onSend={send}
          />
        )}
      </Column>
    )
  }
})
