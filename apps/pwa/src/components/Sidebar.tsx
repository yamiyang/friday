import { Column, component, Row, ScrollView, Text, View, Input, UnreadBadge, type Node } from '@kinyo/ui'
import { Network, Plus, Users } from 'lucide'
import { listTime, previewText, shortNpub } from '../lib/format'
import type { Chat } from '../model'
import { parseA2ASession, parseLocalSession } from '../sessions'
import type { SessionSummary } from '@friday/schema'
import { agentSeed } from '../personal'
import { palette, SANS, themeOf } from '../theme'
import { Cards } from '../cards/host/Cards'
import { Avatar, IconButton, Line, Rule, Tap, Txt } from './ui'

/** Blend two #RRGGBB palette colors for short hover transitions. */
function mix(from: string, to: string, t: number): string {
  const a = parseInt(from.slice(1), 16)
  const b = parseInt(to.slice(1), 16)
  const channel = (shift: number) =>
    Math.round(((a >> shift) & 255) + (((b >> shift) & 255) - ((a >> shift) & 255)) * t)
  return `rgb(${channel(16)}, ${channel(8)}, ${channel(0)})`
}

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
  second: string
  unread?: number
  text: string
  label?: string
  open: () => void
  active: boolean
  shape?: 'circle' | 'square'
  actorId?: string
  sub?: boolean
  group?: boolean
  groupParticipants?: { id: string; name: string }[]
  children?: Row[]
}

const statusLabel: Record<string, string> = {
  idle: '空闲',
  running: '进行中',
  waiting: '等待',
  stopped: '已停止',
  failed: '失败',
}

function summarySecond(item: SessionSummary, names: string, status: string, now: Date) {
  return [
    item.lastMessage || item.goal || '',
    item.lastMessage && item.goal ? item.goal : '',
    names,
    status,
    item.nextCheckAt ? listTime(item.nextCheckAt / 1000, now) : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

function summaryLabel(item: SessionSummary, names: string, status: string) {
  return [
    item.title || names || '会话',
    names,
    item.goal,
    item.lastMessage,
    item.unread ? `${item.unread} 未读` : '',
    status,
  ]
    .filter(Boolean)
    .join('，')
}

function sessionRow(item: SessionSummary, chat: Chat, now: Date): Row {
  const names = item.participants.map((actor) => actor.name).join('、')
  const status = statusLabel[item.status]!
  return {
    type: 'session',
    id: item.id,
    title: item.title || names || '会话',
    seed: item.id,
    time: '',
    badge: '',
    unread: item.unread,
    preview: item.lastMessage || item.goal || '',
    second: summarySecond(item, names, status, now),
    text: [names, item.goal, item.lastMessage].filter(Boolean).join(' '),
    label: summaryLabel(item, names, status),
    open: () => chat.openUnified(item),
    active: chat.selectedUnified.value?.id === item.id,
    shape: item.participants.some((actor) => actor.kind === 'agent') ? 'square' : 'circle',
  }
}

function localRow(
  item: SessionSummary,
  chat: Chat,
  now: Date,
  agentId: string,
  session: string,
): Row {
  const names = item.participants.map((actor) => actor.name).join('、')
  const status = statusLabel[item.status]!
  return {
    type: 'local-session',
    id: item.id,
    title: item.title.trim() || item.lastMessage || '未命名会话',
    seed: agentSeed(agentId),
    time: '',
    badge: '',
    unread: item.unread,
    preview: item.lastMessage || item.goal || '',
    second: summarySecond(item, names, status, now),
    text: [names, item.goal, item.lastMessage].filter(Boolean).join(' '),
    label: summaryLabel(item, names, status),
    open: () => chat.openSession(agentId, session),
    active: false,
    sub: true,
  }
}

function subRow(item: SessionSummary, chat: Chat, now: Date, open: () => void): Row {
  const names = item.participants.map((actor) => actor.name).join('、')
  const status = statusLabel[item.status]!
  return {
    type: 'subsession',
    id: item.id,
    title: item.title.trim() || '未命名会话',
    seed: item.id,
    time: '',
    badge: '',
    unread: item.unread,
    preview: item.lastMessage || item.goal || '',
    second: summarySecond(item, names, status, now),
    text: [names, item.goal, item.lastMessage].filter(Boolean).join(' '),
    label: summaryLabel(item, names, status),
    open,
    active: chat.selectedUnified.value?.id === item.id,
    sub: true,
  }
}

function groupRow(item: SessionSummary, chat: Chat, now: Date): Row {
  const names = item.participants.map((actor) => actor.name).join('、')
  const status = statusLabel[item.status]!
  return {
    type: 'group',
    id: item.id,
    title: item.title || names || '群聊',
    seed: item.id,
    time: '',
    badge: '',
    unread: item.unread,
    preview: item.lastMessage || item.goal || '',
    second: summarySecond(item, names, status, now),
    text: [names, item.goal, item.lastMessage].filter(Boolean).join(' '),
    label: summaryLabel(item, names, status),
    open: () => chat.openUnified(item),
    active: chat.selectedUnified.value?.id === item.id,
    group: true,
    groupParticipants: item.participants.map((actor) => ({ id: actor.id, name: actor.name })),
  }
}

function normalizeActor(value: string) {
  return value.startsWith('being:') ? value.slice(6) : value
}

function matches(actor: { id: string; name: string }, row: Row) {
  const actorKeys = [actor.id, actor.name].filter(Boolean).map(normalizeActor)
  const rowKeys = [row.actorId!, row.id, row.title].map(normalizeActor)
  return actorKeys.some((key) => rowKeys.includes(key))
}

function rows(chat: Chat, now: Date): Row[] {
  const { threads } = chat.conversations
  const localByAgent = new Map<string, { item: SessionSummary; session: string }[]>()
  for (const item of chat.unified.items.value) {
    const local = parseLocalSession(item.id)
    if (!local) continue
    const list = localByAgent.get(local.agentId) ?? []
    list.push({ item, session: local.session })
    localByAgent.set(local.agentId, list)
  }
  const top: Row[] = [
    ...chat.agents().map(({ id, name, connected }) => {
      const thread = threads.value[id]
      const head = chat.personal.value?.history?.[id]
      const pending = !thread || (thread.read && thread.session === head?.session)
      const lastPrompt =
        thread?.messages.findLast((m) => m.content)?.content ??
        (pending ? head?.preview : undefined)
      const preview = thread?.busy
        ? '正在处理…'
        : lastPrompt
          ? lastLine(lastPrompt, false)
          : connected
            ? '已连接'
            : '未连接'
      return {
        type: 'agent',
        id,
        title: name,
        seed: agentSeed(id),
        time: '',
        badge: '',
        preview,
        second: preview,
        text: lastPrompt ?? '',
        open: () => chat.open(id),
        active: chat.selected.value === id,
        actorId: id,
        shape: 'square' as const,
      }
    }),
    ...chat.snapshot.value.peers.flatMap((peer) => {
      const message = peer.messages.at(-1)
      const preview = message ? lastLine(message.text, message.mine) : ''
      const time = message ? listTime(message.time / 1000, now) : ''
      const base: Row = {
        type: 'peer',
        id: peer.pubkey,
        title: peer.name,
        seed: peer.pubkey,
        badge: peer.request ? '陌生人' : '',
        time,
        preview,
        second: [preview, time].filter(Boolean).join(' · '),
        text: message?.text ?? '',
        open: () => chat.open(peer.pubkey),
        active: chat.selected.value === peer.pubkey && !chat.selectedSession.value,
        actorId: peer.pubkey,
      }
      const extra = (peer.sessions ?? [])
        .filter((session) => session.id !== 'default')
        .map((session): Row => {
          const last = peer.messages.findLast((m) => m.session === session.id)
          const line = last ? lastLine(last.text, last.mine) : '新会话'
          const at = last ? listTime(last.time / 1000, now) : ''
          return {
            type: 'direct-session',
            id: `direct:${peer.pubkey}:${session.id}`,
            title: session.title,
            seed: peer.pubkey,
            badge: '会话',
            time: at,
            preview: line,
            second: [line, at].filter(Boolean).join(' · '),
            text: [peer.name, session.title, last?.text].filter(Boolean).join(' '),
            label: [session.title, peer.name, line].join('，'),
            open: () => chat.openSession(peer.pubkey, session.id),
            active:
              chat.selected.value === peer.pubkey && chat.selectedSession.value === session.id,
          }
        })
      return [base, ...extra]
    }),
  ]
  for (const row of top) {
    if (row.type !== 'agent') continue
    const id = row.actorId!
    const head = chat.personal.value?.history?.[id]?.session
    const selected = chat.selected.value === id ? chat.selectedSession.value : undefined
    const extra = (localByAgent.get(id) ?? []).filter(
      ({ session }) => session !== head && session !== selected,
    )
    if (extra.length)
      row.children = [
        ...(row.children ?? []),
        ...extra.map(({ item, session }) => localRow(item, chat, now, id, session)),
      ]
  }
  const a2aBySession = new Map<string, SessionSummary>()
  for (const item of chat.unified.items.value) {
    if (item.kind !== 'a2a') continue
    const key = parseA2ASession(item.id)?.session ?? item.id
    if (!a2aBySession.has(key)) a2aBySession.set(key, item)
  }
  const a2a = [...a2aBySession.values()]
  const attached = new Set<string>()
  for (const item of a2a) {
    const observers = new Set(
      item.members
        .filter((member) => member.role === 'observer')
        .map((member) => normalizeActor(member.actorId)),
    )
    const actors = new Map<string, (typeof item.participants)[number]>()
    for (const actor of item.participants) {
      const id = normalizeActor(actor.id)
      if (!observers.has(id) && !actors.has(id)) actors.set(id, actor)
    }
    for (const actor of actors.values()) {
      const parent =
        top.find((row) => matches(actor, row)) ?? top.find((row) => row.type === 'agent')!
      const underlying = parseA2ASession(item.id)?.session ?? item.id
      const key = `${parent.actorId}:${underlying}`
      if (attached.has(key)) continue
      attached.add(key)
      ;(parent.children ??= []).push(
        subRow(item, chat, now, () =>
          chat.openUnified(item, {
            id: parent.actorId!,
            name: parent.title,
          }),
        ),
      )
    }
  }
  for (const item of chat.unified.items.value) {
    if (parseLocalSession(item.id) || item.kind === 'a2a') continue
    if (item.kind === 'group') top.push(groupRow(item, chat, now))
    else top.push(sessionRow(item, chat, now))
  }
  return top
}

function Badge({ label }: { label: string }) {
  const c = palette.value
  const color = label === '陌生人' ? c.warn : c.muted
  return (
    <View backgroundColor={c.lineStrong} className="p-[1px] rounded-[5px] shrink-0">
      <View backgroundColor={c.bg} className="rounded px-[5px]">
        <Text fontSize="xs" fontFamily={SANS} color={color}>
          {label}
        </Text>
      </View>
    </View>
  )
}

/** Group avatar: up to nine participant avatars placed on a golden-angle spiral. */
export function GroupAvatar({
  participants,
  size = 36,
}: {
  participants: readonly { id: string; name: string }[]
  size?: number
}) {
  const c = palette.value
  const shown = participants.slice(0, 9)
  const child = Math.max(10, Math.round(size * (shown.length > 4 ? 0.36 : 0.46)))
  const inner = (size - child) / 2 - 1
  return (
    <View
      width={size}
      height={size}
      borderRadius={size / 2}
      borderWidth={1}
      borderColor={c.line}
      overflow="hidden"
      className="relative shrink-0"
      backgroundColor={c.surface}
    >
      {shown.map((actor, index) => {
        const angle = index * 2.399963
        const radius = shown.length === 1 ? 0 : inner * Math.sqrt((index + 0.5) / shown.length)
        const x = size / 2 + Math.cos(angle) * radius - child / 2
        const y = size / 2 + Math.sin(angle) * radius - child / 2
        return (
          <Row key={actor.id} className="absolute" left={x} top={y} width={child} height={child}>
            <Avatar seed={actor.id} size={child} />
          </Row>
        )
      })}
    </View>
  )
}

export const Sidebar = component<{ chat: Chat }>(({ signal, onCleanup }) => {
  const query = signal('')
  const archivedOpen = signal(false)
  const archived = signal<SessionSummary[]>([])
  const archivedBusy = signal(false)
  const expanded = signal<Record<string, boolean>>({})
  const hoverLevel = signal<Record<string, number>>({})
  const progress = signal<Record<string, number>>({})
  const frames = new Map<string, number>()
  const hoverFrames = new Map<string, number>()
  onCleanup(() => {
    for (const frame of frames.values()) cancelAnimationFrame(frame)
    for (const frame of hoverFrames.values()) cancelAnimationFrame(frame)
    frames.clear()
    hoverFrames.clear()
  })
  function animateHover(id: string, target: number) {
    const existing = hoverFrames.get(id)
    if (existing) cancelAnimationFrame(existing)
    const start = hoverLevel.value[id] ?? 0
    const started = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - started) / 140))
      const eased = 1 - Math.pow(1 - t, 2)
      hoverLevel.value = { ...hoverLevel.value, [id]: start + (target - start) * eased }
      if (t < 1) hoverFrames.set(id, requestAnimationFrame(step))
      else hoverFrames.delete(id)
    }
    hoverFrames.set(id, requestAnimationFrame(step))
  }
  function animate(id: string, target: number) {
    const existing = frames.get(id)
    if (existing) cancelAnimationFrame(existing)
    const start = progress.value[id] ?? 0
    const started = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - started) / 220))
      const eased = 1 - Math.pow(1 - t, 3)
      const value = start + (target - start) * eased
      progress.value = { ...progress.value, [id]: value }
      if (t < 1) frames.set(id, requestAnimationFrame(step))
      else {
        frames.delete(id)
        if (target === 0) expanded.value = { ...expanded.value, [id]: false }
      }
    }
    frames.set(id, requestAnimationFrame(step))
  }
  return ({ chat }) => {
    const c = palette.value
    const { direct } = chat
    async function loadArchived() {
      archivedBusy.value = true
      try {
        archived.value = await chat.unified.archived()
      } catch {
        archived.value = []
      } finally {
        archivedBusy.value = false
      }
    }
    async function toggleArchived() {
      archivedOpen.value = !archivedOpen.value
      if (archivedOpen.value) await loadArchived()
    }
    async function restoreArchived(item: SessionSummary) {
      archivedBusy.value = true
      try {
        await chat.unified.unarchive(item.id)
        await chat.unified.refresh()
        await loadArchived()
        chat.notify('已恢复')
      } catch {
        chat.notify('恢复失败')
      } finally {
        archivedBusy.value = false
      }
    }
    const me = direct.identity.pubkey
    const connected = chat.snapshot.value.connected
    const meName = direct.name || shortNpub(me)
    const status = connected ? '已连接' : '离线'
    const q = query.value.trim().toLowerCase()
    const list = rows(chat, new Date()).filter(
      (item) =>
        !q ||
        `${item.title} ${item.text} ${item.second}`
          .toLowerCase()
          .includes(q),
    )
    const renderRow = (item: Row, depth = 0, parentId?: string, reveal = 1): Node[] => {
      const children = item.children ?? []
      const open = expanded.value[item.id] === true
      const visible = open ? children : []
      const p = open ? (progress.value[item.id] ?? 0) : 0
      if (item.sub)
        return [
          <Tap
            key={`${parentId!}:${item.id}`}
            testId={`${item.type}:${parentId!}:${item.id}`}
            label={[item.title, item.unread ? `${item.unread} 未读` : ''].filter(Boolean).join('，')}
            onClick={item.open}
            height={Math.round(28 * reveal)}
            borderRadius={6}
            backgroundColor={item.active ? c.hover : undefined}
          >
            <Row
              className="pr-[9px] gap-2 items-center overflow-hidden"
              paddingLeft={23}
              height={Math.round(28 * reveal)}
            >
              <Line key="name" weight={600} size="xs" minWidth={0} flexShrink={1}>
                {item.title}
              </Line>
              <View key="space" className="flex-1" />
              {item.unread ? (
                <View flexShrink={0}>
                  <UnreadBadge count={item.unread} size="sm" />
                </View>
              ) : null}
            </Row>
          </Tap>,
        ]
      return [
        <Tap
            key={item.id}
            testId={item.type + ':' + item.id}
            label={
              item.label ??
              [item.title, item.badge, item.second].filter(Boolean).join('，')
            }
            onClick={item.open}
            borderRadius={8}
            backgroundColor={item.active ? c.hover : undefined}
          >
            <Row className="p-[7px] gap-2.5 items-center">
              {item.group ? (
                <GroupAvatar participants={item.groupParticipants!} size={36} />
              ) : (
                <Avatar seed={item.seed} size={36} shape={item.shape} />
              )}
              <Column className="flex-1 gap-0.5 min-w-0">
                <Row className="gap-2 items-center">
                  <Line key="name" weight={500} minWidth={0} flexShrink={1}>
                    {item.title}
                  </Line>
                  {item.type !== 'session' && item.type !== 'direct-session' && (
                    <Cards key="cards" boards={chat.boardsOf(item.id)} slot="name.right" />
                  )}
                  <View key="space" className="flex-1" />
                  {item.time && (
                    <Txt key="time" muted fontSize="xs" flexShrink={0}>
                      {item.time}
                    </Txt>
                  )}
                </Row>
                <Row className="gap-2 items-center">
                  <Line flex={1} size="xs" color={c.muted}>
                    {item.second}
                  </Line>
                  {item.unread ? <View flexShrink={0}><UnreadBadge count={item.unread} size="sm" /></View> : item.badge && <Badge label={item.badge} />}
                </Row>
              </Column>
            </Row>
          </Tap>,
          ...visible.flatMap((child) => renderRow(child, depth + 1, item.id, p)),
          ...(children.length > 0 ? [
            <Tap
              key={item.id + ':more'}
              testId={'more:' + item.id}
              label={open ? '收起子会话' : '展开子会话'}
              variant="plain"
              alignSelf="stretch"
              onClick={() => {
                if (open) animate(item.id, 0)
                else {
                  expanded.value = { ...expanded.value, [item.id]: true }
                  animate(item.id, 1)
                }
              }}
              height={16}
              marginTop={-5}
              marginBottom={-3}
              borderRadius={6}
              onHoverChange={(value: boolean) => animateHover(item.id, value ? 1 : 0)}
            >
              <Row
                className="items-center justify-center"
                width="100%"
                height={16}
              >
                {open ? (
                  <Txt
                    fontSize="xs"
                    color={mix(c.muted, c.fg, hoverLevel.value[item.id] ?? 0)}
                  >
                    收起
                  </Txt>
                ) : (
                  <Row
                    gap={3}
                    items-center
                    borderRadius={6}
                    backgroundColor={mix(
                      c.hover,
                      c.line,
                      hoverLevel.value[item.id] ?? 0,
                    )}
                    paddingLeft={4}
                    paddingRight={4}
                    paddingTop={2}
                    paddingBottom={2}
                  >
                    {[0, 1, 2].map((dot) => {
                      const level = hoverLevel.value[item.id] ?? 0
                      return (
                        <View
                          key={dot}
                          width={3 + 0.5 * level}
                          height={3 + 0.5 * level}
                          borderRadius={1.5 + 0.25 * level}
                          backgroundColor={mix(c.muted, c.fg, level)}
                        />
                      )
                    })}
                  </Row>
                )}
              </Row>
            </Tap>,
          ] : []),
      ]
    }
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
            <>
              <IconButton icon={Network} label="组织架构" onClick={() => chat.show('组织架构')} />
              <IconButton icon={Users} label="新建群聊" onClick={() => chat.show('新建群聊')} />
            </>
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
            <Txt key="empty" muted fontSize="sm" margin={12}>
              没有匹配的会话
            </Txt>
          )}
          {list.map((item) => renderRow(item))}
        </ScrollView>
        <Rule />
        <Column className="p-2 gap-1 shrink-0">
          <Tap
            testId="archived-toggle"
            label={archivedOpen.value ? '收起已归档会话' : '查看已归档会话'}
            onClick={() => void toggleArchived()}
          >
            <Row className="p-1.5 gap-2 items-center">
              <Txt fontSize="xs" fontWeight={500}>已归档</Txt>
              <View className="flex-1" />
              <Txt fontSize="xs" muted>{archivedOpen.value ? '收起' : '查看'}</Txt>
            </Row>
          </Tap>
          {archivedOpen.value && (
            <ScrollView className="gap-1" maxHeight={220} semantics={{ name: '已归档会话' }}>
              {!archived.value.length && !archivedBusy.value && (
                <Txt fontSize="xs" muted padding={6}>没有已归档的会话</Txt>
              )}
              {archived.value.map((item) => (
                <Row key={item.id} testId={`archived:${item.id}`} className="p-1.5 gap-2 items-center">
                  <Column className="flex-1 min-w-0">
                    <Line weight={500} minWidth={0} flexShrink={1}>{item.title || '未命名会话'}</Line>
                    <Line size="xs" color={c.muted}>{item.lastMessage || item.goal || ''}</Line>
                  </Column>
                  <Tap
                    testId={`archived-restore:${item.id}`}
                    label={`恢复 ${item.title}`}
                    disabled={archivedBusy.value}
                    onClick={() => void restoreArchived(item)}
                  >
                    <Row className="px-2 py-1 rounded" backgroundColor={c.hover}>
                      <Txt fontSize="xs">恢复</Txt>
                    </Row>
                  </Tap>
                </Row>
              ))}
            </ScrollView>
          )}
        </Column>
      </Column>
    )
  }
})
