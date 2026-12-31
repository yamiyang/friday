import { Column, mot, Row, ScrollView, Text, View, Input } from 'motmot'
import { Plus } from 'lucide'
import { listTime, previewText, shortNpub } from '../lib/format'
import type { Chat } from '../model'
import { agentSeed } from '../personal'
import { palette, SANS, themeOf } from '../theme'
import { Cards } from '../cards/host/Cards'
import { Avatar, IconButton, Line, lineWidth, Rule, Tap, Txt } from './ui'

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

function Badge({ label }: { label: string }) {
  const c = palette.value
  const color = label === '陌生人' ? c.warn : c.muted
  return (
    <View backgroundColor={c.lineStrong} borderRadius={5} padding={1} flexShrink={0}>
      <View backgroundColor={c.bg} borderRadius={4} paddingLeft={5} paddingRight={5}>
        <Text fontSize={10.5} lineHeight={15} fontFamily={SANS} color={color}>
          {label}
        </Text>
      </View>
    </View>
  )
}

export const Sidebar = mot<{ chat: Chat }>(({ signal }) => {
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
      <Column flex={1} backgroundColor={c.bg}>
        <Row
          height={56}
          paddingLeft={10}
          paddingRight={10}
          gap={6}
          alignItems="center"
          flexShrink={0}
        >
          <Tap
            testId="profile"
            label={`我的资料与设置，${status}`}
            flex={1}
            onClick={() => chat.show('我的资料与设置')}
          >
            <Row gap={8} padding={6} alignItems="center">
              <Avatar seed={me} size={28} />
              <Line
                key="name"
                weight={600}
                width={lineWidth(meName, 14, 600)}
                maxWidth={160}
                flexShrink={1}
              >
                {meName}
              </Line>
              <Cards key="cards" boards={chat.boardsOf(me)} slot="name.right" />
              <View key="space" flex={1} />
              <View
                width={8}
                height={8}
                borderRadius={4}
                flexShrink={0}
                backgroundColor={connected ? c.ok : c.muted}
              />
            </Row>
          </Tap>
          <IconButton icon={Plus} label="新建聊天" onClick={chat.add} />
        </Row>
        <Rule />
        <View padding={10} flexShrink={0}>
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
        <ScrollView flex={1} padding={8} paddingTop={0} gap={2} semantics={{ name: '会话列表' }}>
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
              <Row gap={10} padding={9} alignItems="center">
                <Avatar seed={item.seed} size={36} />
                <Column flex={1} gap={2}>
                  <Row gap={8} alignItems="center">
                    <Line key="name" weight={500} width={lineWidth(item.title, 14, 500)}>
                      {item.title}
                    </Line>
                    <Cards key="cards" boards={chat.boardsOf(item.id)} slot="name.right" />
                    <View key="space" flex={1} />
                    <Txt key="time" muted fontSize={11} flexShrink={0}>
                      {item.time}
                    </Txt>
                  </Row>
                  <Row gap={8} alignItems="center">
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
