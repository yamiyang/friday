import { Column, mot, Paint, Row, View } from 'motmot'
import { CardEditor } from './cards/host/CardEditor'
import { CardPanel } from './cards/host/CardPanel'
import { ChatView } from './conversation/ChatView'
import { Dialog } from './components/Dialog'
import { HistoryDialog } from './conversation/HistoryDialog'
import { Sidebar } from './components/Sidebar'
import { Button, CopyButton, Heading, Rule, Txt } from './components/ui'
import { Add, Connect, Invite, Profile } from './Dialogs'
import { ContactPanel } from './ContactPanel'
import type { Chat, Shell } from './model'
import { PersonalSettings } from './PersonalSettings'
import { narrow, palette } from './theme'

type Props = { chat: Chat }

export const Main = mot<{ shell: Shell }>(() => ({ shell }) => {
  const c = palette.value
  const chat = shell.chat.value
  return (
    <Column flex={1} backgroundColor={c.surface}>
      {chat ? <Workspace chat={chat} /> : <Loading shell={shell} />}
    </Column>
  )
})

const Loading = mot<{ shell: Shell }>(() => ({ shell }) => (
  <Column flex={1} padding={24} gap={16} alignItems="center" justifyContent="center">
    {shell.failed.value ? (
      <>
        <Txt maxWidth={420}>
          暂时无法读取本机设置，请检查 Friday Chat 服务。如浏览器尚未配对，请使用启动器打开的链接。
        </Txt>
        <Row gap={8}>
          <Button tone="primary" onClick={shell.load}>
            重试
          </Button>
          <Button onClick={shell.skip}>仅使用聊天</Button>
        </Row>
      </>
    ) : (
      <Txt muted>正在读取 Being 设置…</Txt>
    )}
  </Column>
))

const SIDEBAR = 300
const RADIUS = 12
/** Motmot styles have neither borders nor single rounded corners. This covers the square corner
 *  of the main pane and joins its left and top lines with an arc. */
function Corner() {
  const c = palette.value
  return (
    <Paint
      key="corner"
      position="absolute"
      left={SIDEBAR}
      top={0}
      width={RADIUS}
      height={RADIUS}
      render={({ ctx, width, height }) => {
        ctx.fillStyle = c.bg
        ctx.fillRect(0, 0, width, height)
        ctx.beginPath()
        ctx.moveTo(width, height)
        ctx.arc(width, height, width - 0.5, Math.PI, Math.PI * 1.5)
        ctx.closePath()
        ctx.fillStyle = c.surface
        ctx.fill()
        ctx.beginPath()
        ctx.arc(width, height, width - 0.5, Math.PI, Math.PI * 1.5)
        ctx.strokeStyle = c.line
        ctx.lineWidth = 1
        ctx.stroke()
      }}
    />
  )
}

const Workspace = mot<Props>(() => ({ chat }) => {
  const c = palette.value
  const selected = chat.selected.value
  const known = !!chat.peerOf() || chat.agents().some((a) => a.id === selected)
  const compact = narrow.value
  return (
    <Row flex={1}>
      {(!compact || !selected) && (
        <View key="sidebar" width={compact ? '100%' : SIDEBAR} flexShrink={0}>
          <Sidebar chat={chat} />
        </View>
      )}
      {!compact && <View key="edge" width={1} flexShrink={0} backgroundColor={c.line} />}
      {(!compact || selected) && (
        <Column key="main" flex={1}>
          {!compact && <Rule key="top" />}
          {selected && known ? (
            <ChatView key={selected} chat={chat} id={selected} />
          ) : (
            <Column key="none" flex={1} gap={12} alignItems="center" justifyContent="center">
              <Heading fontSize={18}>选择一个会话开始聊天</Heading>
              <Txt muted>或者把你的邀请链接发给朋友，让对方添加你。</Txt>
              <Row gap={8} marginTop={8}>
                <Button tone="primary" onClick={chat.add}>
                  新建聊天
                </Button>
                <Button testId="invite" onClick={() => chat.show('我的邀请链接')}>
                  我的邀请链接
                </Button>
              </Row>
            </Column>
          )}
        </Column>
      )}
      {!compact && <Corner />}
      <Toast key="toast" chat={chat} />
    </Row>
  )
})

const Toast = mot<Props>(() => ({ chat }) => {
  const c = palette.value
  if (!chat.toast.value) return null
  return (
    <Row position="absolute" left={0} right={0} bottom={110} justifyContent="center">
      <View
        backgroundColor={c.primary}
        borderRadius={9}
        padding={10}
        paddingLeft={16}
        paddingRight={16}
      >
        <Txt fontSize={13} color={c.onPrimary}>
          {chat.toast.value}
        </Txt>
      </View>
    </Row>
  )
})

export const Dialogs = mot<{ shell: Shell }>(() => ({ shell }) => {
  const chat = shell.chat.value
  if (chat?.cardDialog.value) return chat.cardDialog.value
  const panel = chat?.panel.value
  if (!chat || !panel) return null
  const close = () => chat.show()
  if (panel === '历史对话') return <HistoryDialog key={panel} chat={chat} onClose={close} />
  if (panel === '主页') return <CardPanel key={panel} chat={chat} onClose={close} />
  return (
    <Dialog key={panel} title={panel} onClose={close}>
      <Body chat={chat} close={close} />
    </Dialog>
  )
})

const Body = mot<Props & { close: () => void }>(() => ({ chat, close }) => {
  const share = () => chat.show('我的邀请链接')
  const personal = chat.personal.value
  switch (chat.panel.value) {
    case '新建聊天':
      return (
        <Column gap={12}>
          {personal && (
            <Button testId="new-agent" onClick={() => chat.preferences('new')}>
              新建 Being
            </Button>
          )}
          <Add
            key={chat.invite.value}
            direct={chat.direct}
            invite={chat.invite.value}
            open={chat.open}
          />
          <Button onClick={share}>我的邀请链接</Button>
        </Column>
      )
    case '我的邀请链接':
      return <Invite link={chat.direct.invite()} />
    case '我的资料与设置':
      return (
        <Column gap={12}>
          <Button onClick={share}>我的邀请链接</Button>
          <Button onClick={chat.myCards}>我的卡片</Button>
          {personal && <Button onClick={() => chat.preferences('agents')}>Being 管理</Button>}
          <Profile direct={chat.direct} close={close} reload={chat.reload} />
        </Column>
      )
    case '联系人信息':
      return (
        <Column gap={12}>
          <Txt>在另一个可信渠道核对完整公钥后再交流敏感信息。</Txt>
          <Txt mono selectable fontSize={12}>
            {chat.selected.value}
          </Txt>
          <CopyButton value={chat.selected.value!} label="复制公钥" />
        </Column>
      )
    case 'Being 联系人':
      return <ContactPanel agent={chat.profileOf()!} direct={chat.direct} />
    case '卡片':
      return <CardEditor chat={chat} />
    case 'Being 设置': {
      const { initial, agentId } = chat.tab.value
      return (
        <PersonalSettings
          key={initial + ':' + agentId}
          state={personal!}
          initial={initial}
          agentId={agentId}
          onChange={chat.update}
          onRemote={() => chat.show('连接 Being')}
        />
      )
    }
    default:
      return <Connect link={chat.remote.value} onChange={chat.connect} />
  }
})
