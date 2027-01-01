import { Column, component, Row, ScrollView, Text, View, Input } from '@kinyo/ui'
import { Network, Plus } from 'lucide'
import { listTime, previewText, shortNpub } from '../lib/format'
import type { Chat } from '../model'
import { agentSeed } from '../personal'
import { palette, SANS, themeOf } from '../theme'
import { Cards } from '../cards/host/Cards'
import { Avatar, IconButton, Line, Rule, Tap, Txt } from './ui'

function lastLine(text: string, mine: boolean): string {
  const body = previewText(text)
  return mine ? `我：${body}` : body
}

function rows(chat: Chat, now: Date) {
  const { threads } = chat.conversations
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
        badge: 'Being',
        preview: thread?.busy
          ? '正在处理…'
          : lastPrompt
            ? lastLine(lastPrompt, false)
            : connected
              ? '已连接'
              : '未连接',
        text: lastPrompt ?? '',
      }
    }),
    ...chat.snapshot.value.peers.map((peer) => {
      const message = peer.messages.at(-1)
      return {
        type: 'peer',
        id: peer.pubkey,
        title: peer.name,
        seed: peer.pubkey,
        badge: peer.request ? '陌生人' : '',
        time: message ? listTime(message.time / 1000, now) : '',
        preview: message ? lastLine(message.text, message.mine) : '',
        text: message?.text ?? '',
      }
    }),
  ]
}

function SidebarAvatar({ seed, size }: { seed: string; size: number }) {
  const c = palette.value
  return (
    <View
      width={size}
      height={size}
      borderRadius={size / 2}
      borderWidth={1}
      borderColor={c.line}
      overflow="hidden"
      className="shrink-0"
    >
      <Avatar seed={seed} size={size} />
    </View>
  )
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
      (item) => !q || `${item.title} ${item.text}`.toLowerCase().includes(q),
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
              <SidebarAvatar seed={me} size={28} />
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
              label={[item.title, item.badge, item.preview, item.time].filter(Boolean).join('，')}
              onClick={() => chat.open(item.id)}
              borderRadius={8}
              backgroundColor={item.id === chat.selected.value ? c.hover : undefined}
            >
              <Row className="p-[9px] gap-2.5 items-center">
                <SidebarAvatar seed={item.seed} size={36} />
                <Column className="flex-1 gap-0.5">
                  <Row className="gap-2 items-center">
                    <Line key="name" weight={500} minWidth={0} flexShrink={1}>
                      {item.title}
                    </Line>
                    <Cards key="cards" boards={chat.boardsOf(item.id)} slot="name.right" />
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
                </Column>
              </Row>
            </Tap>
          ))}
        </ScrollView>
      </Column>
    )
  }
})
