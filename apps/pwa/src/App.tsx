import { useEffect, useState } from 'react'
import type { Direct, DirectState } from './direct'
import { loadPersonal, localConnection, type PersonalState } from './personal'
import { PersonalSettings } from './PersonalSettings'
import { useConversations } from './conversations'
import { Add, Connect, Invite, Modal, Profile, type Connection } from './Dialogs'
import { CopyButton } from './Thread'
import { Sidebar } from './components/Sidebar'
import { ChatView } from './components/ChatView'
import { Collaboration } from './Room'

type Panel =
  | '新建聊天'
  | '协作讨论'
  | '我的邀请链接'
  | '我的资料与设置'
  | '连接 Agent'
  | 'Agent 设置'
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
        '正在读取 Agent 设置…'
      ) : (
        <>
          <p>暂时无法读取本机设置，请检查 Friday Chat 服务。</p>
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

function Chat({ direct, reload, initial }: Props & { initial?: PersonalState }) {
  const [personal, configure] = useState(initial)
  const [remote, linkTo] = useState<Connection>()
  const [tab, setTab] = useState<{ initial: 'model' | 'agents' | 'new'; agentId?: string }>({
    initial: 'model',
  })
  const { threads, reset, send, stop, vote } = useConversations()
  const [snapshot, setSnapshot] = useState<DirectState>({ connected: false, peers: [] })
  const [selected, setSelected] = useState<string>()
  const [panel, show] = useState<Panel | undefined>(
    initial && !initial.model && !location.hash.startsWith('#/add?') ? 'Agent 设置' : undefined,
  )
  const [invite, setInvite] = useState('')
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
  const current = threads[room]
  const link = profile ? localConnection(personal!, profile) : remote
  const now = new Date()
  function preferences(initial: 'model' | 'agents' | 'new', agentId?: string) {
    setTab({ initial, agentId })
    show('Agent 设置')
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
    setSelected(id)
    show(undefined)
    notify('')
  }
  function settings() {
    if (peer) show('联系人信息')
    else if (profile) preferences('agents', profile.id)
    else show('连接 Agent')
  }
  const configureModel = () => preferences('model')
  useEffect(() => {
    void direct.start(setSnapshot).catch(() => notify('无法打开本地消息库，请检查浏览器存储权限。'))
    function hash() {
      if (location.hash.startsWith('#/add?')) {
        setInvite(location.hash)
        show('新建聊天')
        history.replaceState(null, '', location.pathname)
      }
    }
    hash()
    window.addEventListener('hashchange', hash)
    return () => {
      direct.stop()
      window.removeEventListener('hashchange', hash)
    }
  }, [direct])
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
    setInvite('')
    show('新建聊天')
  }
  const share = () => show('我的邀请链接')
  const close = () => show(undefined)
  return (
    <div className={selected ? 'app has-selection' : 'app'}>
      <Sidebar
        direct={direct}
        snapshot={snapshot}
        selectedId={selected}
        now={now}
        onSelect={open}
        onNew={add}
        onSettings={() => show('我的资料与设置')}
        agents={agents.map((a) => ({
          ...a,
          busy: !!threads[a.id]?.busy,
          lastPrompt: threads[a.id]?.turns.at(-1)?.message,
        }))}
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
      {personal && (
        <Collaboration
          visible={panel === '协作讨论'}
          state={personal}
          onCreate={() => preferences('new')}
          onConfigure={() => preferences('model')}
          onClose={close}
        />
      )}
      {panel && panel !== '协作讨论' && (
        <Modal title={panel} close={close}>
          {panel === '新建聊天' && (
            <>
              {personal && (
                <button className="btn" data-testid="new-agent" onClick={() => preferences('new')}>
                  新建 Agent
                </button>
              )}
              {personal && (
                <button
                  type="button"
                  className="btn"
                  data-testid="collaborate"
                  onClick={() => show('协作讨论')}
                >
                  协作讨论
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
                  Agent 管理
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
          {panel === 'Agent 设置' && (
            <PersonalSettings
              state={personal!}
              {...tab}
              onChange={update}
              onRemote={() => show('连接 Agent')}
            />
          )}
          {panel === '连接 Agent' && (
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
