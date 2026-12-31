import { scene } from './muser/scene'
import { useEffect, useState } from 'react'
import type { Direct, DirectState } from './direct'
import { loadPersonal, localConnection, type PersonalState } from './personal'
import { PersonalSettings } from './PersonalSettings'
import { useConversations } from './conversations'
import { Add, Connect, Invite, Modal, Profile, type Connection } from './Dialogs'
import { CopyButton } from './Thread'
import { Sidebar } from './components/Sidebar'
import { ChatView } from './components/ChatView'

type Panel =
  | '新建聊天'
  | '我的邀请链接'
  | '我的资料与设置'
  | '连接 Being'
  | 'Being 设置'
  | '联系人信息'

type Props = { direct: Direct; reload: () => void }

export function App(props: Props) {
  if (!document.querySelector('meta[name="friday-mode"][content="personal"]'))
    return <Chat {...props} />
  return <PersonalApp {...props} />
}

function PersonalApp(props: Props) {
  const [initial, init] = useState<PersonalState>()
  const [status, setStatus] = useState<'load' | 'error' | 'skip'>('load')
  useEffect(() => {
    if (status !== 'load') return
    void loadPersonal().then(init, () => setStatus('error'))
  }, [status])
  if (initial || status === 'skip') return <Chat {...props} initial={initial} />
  return (
    <div className="empty-main" role="status">
      {status === 'load' ? (
        '正在读取 Being 设置…'
      ) : (
        <>
          <p>
            暂时无法读取本机设置，请检查 Friday Chat
            服务。如浏览器尚未配对，请使用启动器打开的链接。
          </p>
          <div className="row-center">
            <button className="btn primary" onClick={() => setStatus('load')}>
              重试
            </button>
            <button className="btn" onClick={() => setStatus('skip')}>
              仅使用聊天
            </button>
          </div>
        </>
      )}
    </div>
  )
}

type ChatProps = Props & { initial?: PersonalState }
type Navigation = {
  selected?: string
  panel?: Panel
  tab: { initial: 'model' | 'agents' | 'new'; agentId?: string }
  invite: string
}
const Chat = scene<ChatProps, Navigation>(
  ({ initial }) => ({
    tab: { initial: 'model' },
    panel:
      initial && !initial.model && !location.hash.startsWith('#/add?') ? 'Being 设置' : undefined,
    invite: '',
  }),
  (props, { selected, panel, tab, invite }, navigate) => (
    <Workspace {...props} {...{ selected, panel, tab, invite, navigate }} />
  ),
)

function Workspace({
  direct,
  reload,
  initial,
  selected,
  panel,
  tab,
  invite,
  navigate,
}: ChatProps & Navigation & { navigate: (next: Partial<Navigation>) => void }) {
  const [personal, configure] = useState(initial)
  const [remote, linkTo] = useState<Connection>()
  const [snapshot, setSnapshot] = useState<DirectState>({ connected: false, peers: [] })
  const show = (panel?: Panel) => navigate({ panel })
  const [toast, notify] = useState('')
  const peer = snapshot.peers.find((p) => p.pubkey === selected)
  // A gateway connection has its own row and cannot replace a local Agent.
  const gatewayId = personal ? 'remote' : 'agent'
  const agents = (personal?.agents ?? []).map(({ id, name }) => ({
    id,
    name,
    connected: !!personal!.model,
  }))
  if (!personal || remote)
    agents.push({ id: gatewayId, name: remote?.info.name ?? 'Friday', connected: !!remote })
  const agent = agents.find((a) => a.id === selected)
  const profile = personal?.agents.find((a) => a.id === selected)
  const room = selected ?? gatewayId
  const { threads, reset, archive, send, stop, vote } = useConversations(
    profile?.id,
    personal?.history?.[room]?.session,
  )
  const current = threads[room]
  const link = profile ? localConnection(personal!, profile) : remote
  const now = new Date()
  function preferences(initial: 'model' | 'agents' | 'new', agentId?: string) {
    navigate({ tab: { initial, agentId }, panel: 'Being 设置' })
  }
  function update(next: PersonalState, changedId?: string) {
    const has = (id?: string) => next.agents.some((a) => a.id === id)
    for (const previous of personal!.agents) {
      if (!changedId || previous.id === changedId || !has(previous.id)) reset(previous.id)
    }
    configure(next)
    open(has(changedId) ? changedId : has(selected) ? selected : next.agents[0]?.id)
  }
  function open(id?: string) {
    navigate({ selected: id, panel: undefined })
    notify('')
  }
  function settings() {
    if (peer) show('联系人信息')
    else if (profile) preferences('agents', profile.id)
    else show('连接 Being')
  }
  const configureModel = () => preferences('model')
  useEffect(() => {
    void direct.start(setSnapshot).catch(() => notify('无法打开本地消息库，请检查浏览器存储权限。'))
    function hash() {
      if (location.hash.startsWith('#/add?')) {
        navigate({ invite: location.hash, panel: '新建聊天' })
        history.replaceState(null, '', location.pathname)
      }
    }
    hash()
    window.addEventListener('hashchange', hash)
    return () => {
      direct.stop()
      window.removeEventListener('hashchange', hash)
    }
  }, [direct, navigate])
  useEffect(() => {
    if (peer?.unread) void direct.read(peer.pubkey).catch(() => notify('未能标记为已读'))
  }, [direct, peer])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => notify(''), 2500)
    return () => clearTimeout(timer)
  }, [toast])

  async function ask(message: string) {
    if (!link) {
      if (profile) configureModel()
      else settings()
      return false
    }
    return send(room, link, message)
  }
  const add = () => {
    navigate({ invite: '', panel: '新建聊天' })
  }
  const share = () => show('我的邀请链接')
  const close = () => show(undefined)
  return (
    <div data-muser="navigation" className={selected ? 'app has-selection' : 'app'}>
      <Sidebar
        direct={direct}
        snapshot={snapshot}
        selectedId={selected}
        now={now}
        onSelect={open}
        onNew={add}
        onSettings={() => show('我的资料与设置')}
        agents={agents.map((a) => {
          const thread = threads[a.id]
          const head = personal?.history?.[a.id]
          const pending = !thread || (thread.read && thread.session === head?.session)
          return {
            ...a,
            busy: !!thread?.busy,
            lastPrompt: thread?.turns.at(-1)?.message ?? (pending ? head?.preview : undefined),
          }
        })}
      />
      <main className="main">
        {peer || agent ? (
          <ChatView
            key={selected}
            session={direct}
            peer={peer}
            now={now}
            link={link}
            agent={agent}
            onConfigure={profile ? configureModel : undefined}
            turns={current?.turns ?? []}
            history={archive}
            notify={notify}
            onBack={() => open()}
            onSettings={settings}
            onReset={() => reset(room)}
            onStop={current?.busy ? () => stop(room) : undefined}
            ask={ask}
            vote={(id, allow) => vote(room, link!, id, allow)}
          />
        ) : (
          <div className="empty-main">
            <h2>选择一个会话开始聊天</h2>
            <p className="muted">或者把你的邀请链接发给朋友，让对方添加你。</p>
            <div className="row-center">
              <button type="button" className="btn primary" onClick={add}>
                新建聊天
              </button>
              <button type="button" className="btn" data-testid="invite" onClick={share}>
                我的邀请链接
              </button>
            </div>
          </div>
        )}
      </main>
      {panel && (
        <Modal title={panel} close={close}>
          {panel === '新建聊天' && (
            <>
              {personal && (
                <button className="btn" data-testid="new-agent" onClick={() => preferences('new')}>
                  新建 Being
                </button>
              )}
              <Add direct={direct} invite={invite} open={open} />
              <button className="btn" onClick={share}>
                我的邀请链接
              </button>
            </>
          )}
          {panel === '我的邀请链接' && <Invite link={direct.invite()} />}
          {panel === '我的资料与设置' && (
            <>
              <button className="btn" onClick={share}>
                我的邀请链接
              </button>
              {personal && (
                <button className="btn" onClick={() => preferences('agents')}>
                  Being 管理
                </button>
              )}
              <Profile direct={direct} close={close} reload={reload} />
            </>
          )}
          {panel === '联系人信息' && (
            <section className="chat-form">
              <p>在另一个可信渠道核对完整公钥后再交流敏感信息。</p>
              <code>{selected}</code>
              <CopyButton value={selected!} label="复制公钥" />
            </section>
          )}
          {panel === 'Being 设置' && (
            <PersonalSettings
              state={personal!}
              {...tab}
              onChange={update}
              onRemote={() => show('连接 Being')}
            />
          )}
          {panel === '连接 Being' && (
            <Connect
              link={remote}
              onChange={(value) => {
                reset(gatewayId)
                linkTo(value)
                open(value || !personal ? gatewayId : personal.agents[0]?.id)
              }}
            />
          )}
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}
