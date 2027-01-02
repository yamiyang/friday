import { Column, component, Row, ScrollView, Text, View, Input } from '@kinyo/ui'
import { Network, Plus } from 'lucide'
import { listTime, previewText, shortNpub } from '../lib/format'
import type { Chat } from '../model'
import { parseLocalSession } from '../sessions'
import type { SessionSummary } from '@friday/schema'
import { agentSeed } from '../personal'
import { palette, SANS, themeOf } from '../theme'
import { Cards } from '../cards/host/Cards'
import { Avatar, IconButton, Line, Rule, Tap, Txt } from './ui'

function lastLine(text: string, mine: boolean): string {
  const body = previewText(text)
  return mine ? `我：${body}` : body
}

type Row = {
  type: string
  id: string
  title: string
  seed: string
  time: string
  badge: string
  preview: string
  text: string
  label?: string
  meta?: string
  open: () => void
  active: boolean
  shape?: 'circle' | 'square'
}

const statusLabel: Record<string, string> = {
  idle: '空闲',
  running: '进行中',
  waiting: '等待',
  stopped: '已停止',
  failed: '失败',
}

function sessionRow(item: SessionSummary, chat: Chat, now: Date): Row {
  const names = item.participants.map((actor) => actor.name).join('、')
  const status = statusLabel[item.status]!
  const local = parseLocalSession(item.id)
  const agent = local ? chat.agents().find((value) => value.id === local.agentId) : undefined
  return {
    type: 'session',
    id: item.id,
    title: item.title || names || '会话',
    seed: local ? agentSeed(local.agentId) : item.id,
    time: '',
    badge: item.unread ? `${item.unread} 未读` : status,
    preview: item.lastMessage || item.goal || '',
    text: [names, item.goal, item.lastMessage].filter(Boolean).join(' '),
    meta: [names, item.goal, status, item.nextCheckAt ? listTime(item.nextCheckAt / 1000, now) : '']
      .filter(Boolean)
      .join(' · '),
    label: [
      item.title || names || '会话',
      names,
      item.goal,
      item.lastMessage,
      item.unread ? `${item.unread} 未读` : '',
      status,
    ]
      .filter(Boolean)
      .join('，'),
    open: () =>
      local ? chat.openSession(local.agentId, local.session) : chat.openUnified(item),
    active: local
      ? chat.selected.value === local.agentId && chat.selectedSession.value === local.session
      : chat.selectedUnified.value?.id === item.id,
    shape:
      local || item.participants.some((actor) => actor.kind === 'agent') ? 'square' : 'circle',
  }
}

function rows(chat: Chat, now: Date): Row[] {
  const { threads } = chat.conversations
  const latestLocal = new Set(
    (chat.personal.value?.agents ?? []).flatMap(({ id }) => {
      const head = chat.personal.value?.history?.[id]
      return head ? [`local:${id}:${head.session}`] : []
    }),
  )
  return [
    ...chat.agents().map(({ id, name, connected }) => {
      const thread = threads.value[id]
      const head = chat.personal.value?.history?.[id]
      const pending = !thread || (thread.read && thread.session === head?.session)
      const lastPrompt =
        thread?.messages.findLast((m) => m.content)?.content ??
        (pending ? head?.preview : undefined)
      return {
        type: 'agent',
        id,
        title: name,
        seed: agentSeed(id),
        time: '',
        badge: '',
        preview: thread?.busy
          ? '正在处理…'
          : lastPrompt
            ? lastLine(lastPrompt, false)
            : connected
              ? '已连接'
              : '未连接',
        text: lastPrompt ?? '',
        open: () => chat.open(id),
        active: chat.selected.value === id,
        shape: 'square' as const,
      }
    }),
    ...chat.snapshot.value.peers.flatMap((peer) => {
      const message = peer.messages.at(-1)
      const base = {
        type: 'peer',
        id: peer.pubkey,
        title: peer.name,
        seed: peer.pubkey,
        badge: peer.request ? '陌生人' : '',
        time: message ? listTime(message.time / 1000, now) : '',
        preview: message ? lastLine(message.text, message.mine) : '',
        text: message?.text ?? '',
        open: () => chat.open(peer.pubkey),
        active: chat.selected.value === peer.pubkey && !chat.selectedSession.value,
      }
      const extra = (peer.sessions ?? [])
        .filter((session) => session.id !== 'default')
        .map((session) => {
          const last = peer.messages.findLast((m) => m.session === session.id)
          const preview = last ? lastLine(last.text, last.mine) : '新会话'
          return {
            type: 'direct-session',
            id: `direct:${peer.pubkey}:${session.id}`,
            title: session.title,
            seed: peer.pubkey,
            badge: '会话',
            time: last ? listTime(last.time / 1000, now) : '',
            preview,
            text: [peer.name, session.title, last?.text].filter(Boolean).join(' '),
            label: [session.title, peer.name, preview].join('，'),
            open: () => chat.openSession(peer.pubkey, session.id),
            active:
              chat.selected.value === peer.pubkey && chat.selectedSession.value === session.id,
          }
        })
      return [base, ...extra]
    }),
    ...chat.unified.items.value
      .filter((item) => !latestLocal.has(item.id))
      .map((item) => sessionRow(item, chat, now)),
  ]
}

function Badge({ label }: { label: string }) {
  const c = palette.value
  const color = label === '陌生人' ? c.warn : c.muted
  return (
    <View backgroundColor={c.lineStrong} className="p-[1px] rounded-[5px] shrink-0">
      <View backgroundColor={c.bg} className="rounded px-[5px]">
        <Text fontSize={10.5} lineHeight={15} fontFamily={SANS} color={color}>
          {label}
        </Text>
      </View>
    </View>
  )
}

export const Sidebar = component<{ chat: Chat }>(({ signal }) => {
  const query = signal('')
  return ({ chat }) => {
    const c = palette.value
    const { direct } = chat
    const me = direct.identity.pubkey
    const connected = chat.snapshot.value.connected
    const meName = direct.name || shortNpub(me)
    const status = connected ? '已连接' : '离线'
    const q = query.value.trim().toLowerCase()
    const list = rows(chat, new Date()).filter(
      (item) =>
        !q ||
        `${item.title} ${item.text} ${item.meta ?? ''}`
          .toLowerCase()
          .includes(q),
    )
    return (
      <Column className="flex-1" backgroundColor={c.bg}>
        <Row className="h-14 px-2.5 gap-1.5 items-center shrink-0">
          <Tap
            testId="profile"
            label={`我的资料与设置，${status}`}
            flex={1}
            onClick={() => chat.show('我的资料与设置')}
          >
            <Row className="p-1.5 gap-2 items-center">
              <Avatar seed={me} size={28} />
              <Line key="name" weight={600} maxWidth={160} flexShrink={1}>
                {meName}
              </Line>
              <Cards key="cards" boards={chat.boardsOf(me)} slot="name.right" />
              <View key="space" className="flex-1" />
              <View
                className="w-2 h-2 rounded shrink-0"
                backgroundColor={connected ? c.ok : c.muted}
              />
            </Row>
          </Tap>
          {chat.personal.value && (
            <IconButton icon={Network} label="组织架构" onClick={() => chat.show('组织架构')} />
          )}
          <IconButton icon={Plus} label="新建聊天" onClick={chat.add} />
        </Row>
        <Rule />
        <View className="p-2.5 shrink-0">
          <Input
            label="搜索会话"
            placeholder="搜索会话"
            theme={themeOf('field')}
            height={36}
            value={query.value}
            onChange={(value) => {
              query.value = value
            }}
          />
        </View>
        <ScrollView className="p-2 flex-1 pt-0 gap-0.5" semantics={{ name: '会话列表' }}>
          {!list.length && (
            <Txt muted fontSize={13} margin={12}>
              没有匹配的会话
            </Txt>
          )}
          {list.map((item) => (
            <Tap
              key={item.id}
              testId={item.type + ':' + item.id}
              label={
                item.label ?? [item.title, item.badge, item.preview, item.time].filter(Boolean).join('，')
              }
              onClick={item.open}
              borderRadius={8}
              backgroundColor={item.active ? c.hover : undefined}
            >
              <Row className="p-[9px] gap-2.5 items-center">
                <Avatar seed={item.seed} size={36} shape={item.shape} />
                <Column className="flex-1 gap-0.5">
                  <Row className="gap-2 items-center">
                    <Line key="name" weight={500} minWidth={0} flexShrink={1}>
                      {item.title}
                    </Line>
                    {item.type !== 'session' && item.type !== 'direct-session' && (
                      <Cards key="cards" boards={chat.boardsOf(item.id)} slot="name.right" />
                    )}
                    <View key="space" className="flex-1" />
                    <Txt key="time" muted fontSize={11} flexShrink={0}>
                      {item.time}
                    </Txt>
                  </Row>
                  <Row className="gap-2 items-center">
                    <Line flex={1} size={12} color={c.muted}>
                      {item.preview}
                    </Line>
                    {item.badge && <Badge label={item.badge} />}
                  </Row>
                  {item.meta && (
                    <Line key="meta" size={11} color={c.muted}>
                      {item.meta}
                    </Line>
                  )}
                </Column>
              </Row>
            </Tap>
          ))}
        </ScrollView>
      </Column>
    )
  }
})
