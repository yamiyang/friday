import { Column, Input, mot, Row, ScrollView, View } from 'motmot'
import { Activity, ArrowLeft, History, Settings, SquarePen, Users } from 'lucide'
import type { DirectState } from '../direct'
import { dayLabel, shortNpub } from '../lib/format'
import type { LocalDraft } from '../lib/drafts'
import type { Chat } from '../model'
import { agentSeed } from '../personal'
import { narrow, palette, themeOf } from '../theme'
import { AgentTurn } from '../Thread'
import type { Turn } from '../timeline'
import { Composer } from './Composer'
import { ConsentCard } from './ConsentCard'
import { MessageItem } from './MessageItem'
import { Alert, Avatar, Button, IconButton, Line, Rule, Txt } from './ui'

export const PAGE_SIZE = 50

type Message = DirectState['peers'][number]['messages'][number]

/** Prepending a page must keep existing keys, so derive them from the turns themselves. */
function keyed(turns: Turn[]) {
  const seen = new Map<number, number>()
  return turns.map((turn) => {
    const n = seen.get(turn.createdAt) ?? 0
    seen.set(turn.createdAt, n + 1)
    return { turn, key: `${turn.createdAt}:${n}` }
  })
}

/** Key it by the message below. A key made from the date would survive at the top of an older
 *  page, and the list would hold that row in place instead of the text being read. */
function Day({ key, label }: { key: string; label: string }) {
  const line = palette.value.line
  return (
    <Row key={key} gap={12} alignItems="center" marginTop={8}>
      <View flex={1} height={1} backgroundColor={line} />
      <Txt muted fontSize={11.5}>
        {label}
      </Txt>
      <View flex={1} height={1} backgroundColor={line} />
    </Row>
  )
}

const Request = mot<{ add: (name?: string) => void }>(({ signal }) => {
  const name = signal('')
  return ({ add }) => {
    const c = palette.value
    return (
      <Column flexShrink={0}>
        <Column padding={12} paddingLeft={20} paddingRight={20} gap={8} backgroundColor={c.warnSoft}>
          <Txt fontSize={13} fontWeight={600}>
            对方不在你的联系人中。
          </Txt>
          <Txt fontSize={13}>
            确认认识对方后再添加；不要打开可疑链接，也不要透露密钥或助记词。
          </Txt>
          <Row gap={8} alignItems="center">
            <Input
              label="备注名"
              placeholder="备注名（可选）"
              theme={themeOf('field')}
              flex={1}
              height={36}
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

export const ChatView = mot<{ chat: Chat; id: string }>(({ signal, ref }) => {
  const limit = signal(PAGE_SIZE)
  const replyTo = signal<Message | undefined>(undefined)
  const list = ref()
  let draft: LocalDraft | undefined
  let draftKey: string | undefined

  return ({ chat, id }) => {
    const c = palette.value
    const now = new Date()
    const { conversations, direct, notify } = chat
    const peer = chat.peerOf()
    const profile = chat.profileOf()
    const agent = chat.agents().find((a) => a.id === id)
    const title = (peer ?? agent)!.name
    const link = chat.link()
    const thread = conversations.threads.value[id]
    const turns = peer ? [] : (thread?.turns ?? [])
    const history = profile && conversations.historyFor(id, chat.latest(id))
    const stop = !peer && thread?.busy ? () => conversations.stop(id) : undefined
    const restoring = !!history?.read && !turns.length
    const messages = peer?.messages.slice(-limit.value) ?? []
    const byId = new Map(messages.map((m) => [m.id, m]))

    // Keep drafts written before the first Agent entered the roster.
    const nextKey = history?.session ? id + '/' + history.session : id === 'default' ? 'agent' : id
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
    async function send(text: string) {
      if (!peer) {
        const sent = await chat.ask(text)
        toEnd()
        return sent
      }
      try {
        await direct.send(id, text, replyTo.value?.id)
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
    const more = peer ? peer.messages.length > limit.value : history?.before !== undefined && !history.read

    return (
      <Column flex={1} backgroundColor={c.surface}>
        <Row
          height={56}
          paddingLeft={narrow.value ? 8 : 20}
          paddingRight={narrow.value ? 8 : 20}
          gap={8}
          alignItems="center"
          flexShrink={0}
        >
          {narrow.value && <IconButton key="back" icon={ArrowLeft} label="返回" onClick={() => chat.open()} />}
          <Avatar key="avatar" seed={peer ? id : agentSeed(id)} size={36} />
          <Column key="title" flex={1}>
            <Line size={16} weight={600} role="heading">
              {title}
            </Line>
            <Line size={12} color={stop ? c.ok : c.muted}>
              {peer
                ? `ID: ${shortNpub(id)} · 端到端加密`
                : stop
                  ? '正在处理…'
                  : link
                    ? link.info.model
                    : '未连接'}
            </Line>
          </Column>
          <Row key="actions" gap={2} flexShrink={0}>
            {profile && (
              <IconButton
                key="contacts"
                icon={Users}
                label="Being 联系人"
                onClick={() => chat.show('Being 联系人')}
              />
            )}
            {history && (
              <IconButton key="status" icon={Activity} label="Being 状态" onClick={() => chat.show('Being 状态')} />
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
            {!peer && link && (
              <IconButton key="new" icon={SquarePen} label="新对话" onClick={() => conversations.reset(id)} />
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
        {peer?.request && <Request add={(name) => void accept(name)} />}
        <ScrollView
          key={'messages:' + (history?.session ?? '')}
          ref={list}
          flex={1}
          padding={20}
          paddingTop={16}
          gap={10}
          maintainVisibleContentPosition
          followEnd={64}
          semantics={{ name: '消息列表' }}
        >
          {history?.read === 'loading' && (
            // As tall as the button it replaces, so the text below does not move.
            <Txt key="loading" muted lineHeight={32} alignSelf="center">
              正在读取历史消息…
            </Txt>
          )}
          {history?.read === 'failed' && (
            <Row key="failed" gap={10} alignItems="center" alignSelf="center">
              <Alert text="无法读取历史消息。" />
              <Button small disabled={!!stop} onClick={history.older}>
                重试
              </Button>
            </Row>
          )}
          {more && (
            <Button
              key="more"
              small
              tone="ghost"
              alignSelf="center"
              disabled={!!stop}
              onClick={() => (peer ? limit.update((n) => n + PAGE_SIZE) : history!.older())}
            >
              加载更早的消息
            </Button>
          )}
          {peer && !messages.length && (
            <Column key="empty" padding={24} gap={4} alignItems="center">
              <Txt muted>消息经过端到端加密，只有会话成员可以阅读。</Txt>
              <Txt muted>发一句问候开始聊天吧。</Txt>
            </Column>
          )}
          {messages.flatMap((m, i) => {
            const day = dayLabel(m.time / 1000, now)
            const previous = messages[i - 1]
            const replied = m.replyTo ? byId.get(m.replyTo) : undefined
            return [
              (!previous || dayLabel(previous.time / 1000, now) !== day) && (
                <Day key={'day:' + m.id} label={day} />
              ),
              <MessageItem
                key={m.id}
                message={{ ...m, createdAt: m.time / 1000 }}
                mine={m.mine}
                pending={m.pending}
                replied={replied && { name: nameOf(replied.mine), text: replied.text }}
                onReply={() => {
                  replyTo.value = m
                }}
                onCopy={() => copy(m.text)}
              >
                {m.consent && (
                  <ConsentCard
                    key="consent"
                    request={m.consent}
                    from={title}
                    known={!peer!.request}
                    decide={(allow) => direct.decide(id, m.id, allow)}
                  />
                )}
              </MessageItem>,
            ]
          })}
          {!restoring && !peer && !turns.length && (
            <Column key="empty" padding={24} gap={12} alignItems="center">
              <Txt muted>
                {link
                  ? `已连接 ${link.info.name}，发一条消息开始对话。`
                  : profile
                    ? `配置模型后即可与 ${title} 对话。`
                    : '连接自己的 Friday Being，开始对话。'}
              </Txt>
              {!link && (
                <Button
                  small
                  tone="primary"
                  testId="connect"
                  onClick={() => (profile ? chat.preferences('model') : chat.settings())}
                >
                  {profile ? '配置模型' : '连接 Being'}
                </Button>
              )}
            </Column>
          )}
          {keyed(turns).flatMap(({ turn, key }, i) => {
            const day = dayLabel(turn.createdAt, now)
            const answer = turn.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n')
            return [
              (!i || dayLabel(turns[i - 1]!.createdAt, now) !== day) && (
                <Day key={'day:' + key} label={day} />
              ),
              <MessageItem
                key={'prompt:' + key}
                mine
                message={{ id: key, createdAt: turn.createdAt, text: turn.message }}
                onCopy={() => copy(turn.message)}
              />,
              <MessageItem
                key={'answer:' + key}
                mine={false}
                message={{ id: key, createdAt: turn.createdAt, text: answer }}
                onCopy={answer ? () => copy(answer) : undefined}
              >
                <AgentTurn
                  turn={turn}
                  vote={(action, allow) => conversations.vote(id, link!, action, allow)}
                  reuse={(text) => void send(text)}
                  stop={stop}
                  reply={send}
                />
              </MessageItem>,
            ]
          })}
        </ScrollView>
        {!restoring && !peer?.request && (
          <Composer
            key={draft.key}
            draft={draft}
            maxLength={profile ? 4096 : 12000}
            sendDisabled={history?.read === 'loading'}
            reply={reply && { name: nameOf(reply.mine), text: reply.text.slice(0, 80) }}
            onCancelReply={() => {
              replyTo.value = undefined
            }}
            onSend={send}
            onStop={stop}
          />
        )}
      </Column>
    )
  }
})
