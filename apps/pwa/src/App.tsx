import { Column, component, Paint, Row, View } from '@kinyo/ui'
import { CardEditor } from './cards/host/CardEditor'
import { CardPanel } from './cards/host/CardPanel'
import { ChatView } from './conversation/ChatView'
import { SessionView } from './conversation/SessionView'
import { Dialog } from './components/Dialog'
import { HistoryDialog } from './conversation/HistoryDialog'
import { Sidebar } from './components/Sidebar'
import { Button, CopyButton, Heading, Rule, Txt } from './components/ui'
import { Add, Connect, Invite, Profile } from './Dialogs'
import { OrganizationPanel } from './organization/OrganizationPanel'
import { ContactPanel } from './ContactPanel'
import { NewGroupDialog } from './GroupDialog'
import type { Chat, Shell } from './model'
import { PersonalSettings } from './PersonalSettings'
import { narrow, palette } from './theme'

type Props = { chat: Chat }

export const Main = component<{ shell: Shell }>(() => ({ shell }) => {
  const c = palette.value
  const chat = shell.chat.value
  return (
    <Column className="flex-1" backgroundColor={c.surface}>
      {chat ? <Workspace key="workspace" chat={chat} /> : <Loading key="loading" shell={shell} />}
    </Column>
  )
})

const Loading = component<{ shell: Shell }>(() => ({ shell }) => (
  <Column className="p-6 flex-1 gap-4 items-center justify-center">
    {shell.failed.value ? (
      <>
        <Txt maxWidth={420}>
          暂时无法读取本机设置，请检查 Friday Chat 服务。如浏览器尚未配对，请使用启动器打开的链接。
        </Txt>
        <Row className="gap-2">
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
/** Join the main pane’s left and top rules with a single rounded corner. */
function Corner() {
  const c = palette.value
  return (
    <Paint
      key="corner"
      className="absolute top-0"
      left={SIDEBAR}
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

const Workspace = component<Props>(() => ({ chat }) => {
  const c = palette.value
  const selected = chat.selected.value
  const unified = chat.selectedUnified.value
  const known = !!chat.peerOf() || chat.agents().some((a) => a.id === selected)
  const compact = narrow.value
  return (
    <Row className="flex-1">
      {(!compact || !selected) && (
        <View key="sidebar" width={compact ? '100%' : SIDEBAR} className="shrink-0">
          <Sidebar chat={chat} />
        </View>
      )}
      {!compact && <View key="edge" className="w-[1px] shrink-0" backgroundColor={c.line} />}
      {(!compact || selected) && (
        <Column key="main" className="flex-1">
          {!compact && <Rule key="top" />}
          {unified ? (
            <SessionView key={unified.id} chat={chat} session={unified} />
          ) : selected && known ? (
            <ChatView
              key={selected + ':' + (chat.selectedSession.value ?? 'default')}
              chat={chat}
              id={selected}
              session={chat.selectedSession.value}
            />
          ) : (
            <Column key="none" className="flex-1 gap-3 items-center justify-center">
              <Heading fontSize="lg">选择一个会话开始聊天</Heading>
              <Txt muted>或者把你的邀请链接发给朋友，让对方添加你。</Txt>
              <Row className="gap-2 mt-2">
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

const Toast = component<Props>(() => ({ chat }) => {
  const c = palette.value
  if (!chat.toast.value) return null
  return (
    <Row className="absolute left-0 right-0 bottom-[110px] justify-center">
      <View backgroundColor={c.primary} className="p-2.5 rounded-[9px] px-4">
        <Txt fontSize="sm" color={c.onPrimary}>
          {chat.toast.value}
        </Txt>
      </View>
    </Row>
  )
})

export const Dialogs = component<{ shell: Shell }>(() => ({ shell }) => {
  const chat = shell.chat.value
  if (chat?.cardDialog.value) return chat.cardDialog.value
  const panel = chat?.panel.value
  if (!chat || !panel) return null
  const close = () => chat.show()
  if (panel === '历史对话') return <HistoryDialog key={panel} chat={chat} onClose={close} />
  if (panel === '主页') return <CardPanel key={panel} chat={chat} onClose={close} />
  return (
    <Dialog
      key={panel}
      title={panel}
      onClose={close}
      maxWidth={panel === '组织架构' ? 1200 : undefined}
    >
      <Body chat={chat} close={close} />
    </Dialog>
  )
})

const Body = component<Props & { close: () => void }>(() => ({ chat, close }) => {
  const share = () => chat.show('我的邀请链接')
  const personal = chat.personal.value
  switch (chat.panel.value) {
    case '新建聊天':
      return (
        <Column className="gap-3">
          {personal && (
            <>
              <Button testId="new-agent" onClick={() => chat.preferences('new')}>
                新建 Being
              </Button>
              <Button testId="new-group" onClick={() => chat.show('新建群聊')}>
                新建群聊
              </Button>
            </>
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
    case '新建群聊':
      return <NewGroupDialog chat={chat} />
    case '我的资料与设置':
      return (
        <Column className="gap-3">
          <Button onClick={share}>我的邀请链接</Button>
          <Button onClick={chat.myCards}>我的卡片</Button>
          {personal && <Button onClick={() => chat.preferences('agents')}>Being 管理</Button>}
          <Profile direct={chat.direct} close={close} reload={chat.reload} />
        </Column>
      )
    case '联系人信息':
      return (
        <Column className="gap-3">
          <Txt>在另一个可信渠道核对完整公钥后再交流敏感信息。</Txt>
          <Txt mono selectable fontSize="xs">
            {chat.selected.value}
          </Txt>
          <CopyButton value={chat.selected.value!} label="复制公钥" />
        </Column>
      )
    case '组织架构':
      return (
        <OrganizationPanel
          owner={{ key: chat.direct.identity.pubkey, name: chat.direct.name }}
          beings={personal!.agents}
        />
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
