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
  | 'Friday 设置'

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
        '正在启动 Friday Agent…'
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
  const [tab, setTab] = useState<'model' | 'friends' | 'new'>('model')
  const { threads, reset, send, stop, vote } = useConversations()
  const [snapshot, setSnapshot] = useState<DirectState>({ connected: false, peers: [] })
  const [selected, setSelected] = useState<string>()
  const [panel, show] = useState<Panel | undefined>(
    initial && !initial.model && !location.hash.startsWith('#/add?') ? 'Friday 设置' : undefined,
  )
  const [invite, setInvite] = useState('')
  const [toast, notify] = useState('')
  const peer = snapshot.peers.find((p) => p.pubkey === selected)
  const friend = personal?.friends.find((f) => f.id === selected)
  const agentName = remote?.info.name ?? personal?.primary?.name
  const room = friend?.id ?? 'agent'
  const current = threads[room]
  const link = remote && !friend ? remote : personal ? localConnection(personal, friend) : undefined
  const now = new Date()
  function preferences(initialTab: 'model' | 'friends' | 'new') {
    setTab(initialTab)
    show('Friday 设置')
  }
  function update(next: PersonalState, select?: string) {
    // Model/key changes restart local sessions. A friend edit resets only that friend.
    if (select === undefined) {
      reset()
      linkTo(undefined)
    } else if (select === 'default') {
      reset('agent')
      linkTo(undefined)
      select = 'agent'
    } else {
      for (const previous of personal!.friends) {
        if (previous.id === select || !next.friends.some((f) => f.id === previous.id))
          reset(previous.id)
      }
    }
    configure(next)
    open(select ?? 'agent')
  }
  function open(id?: string) {
    setSelected(id)
    show(undefined)
    notify('')
  }
  function settings() {
    if (peer) show('联系人信息')
    else if (remote && !friend) show('Agent 设置')
    else if (personal) preferences(personal.model ? 'friends' : 'model')
    else show('连接 Agent')
  }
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
      settings()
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
        agentName={agentName}
        connected={!!remote || !!personal?.model}
        busy={!!threads.agent?.busy}
        lastPrompt={threads.agent?.turns.at(-1)?.message}
        friends={personal?.friends.map((f) => ({
          id: f.id,
          name: f.name,
          busy: !!threads[f.id]?.busy,
          lastPrompt: threads[f.id]?.turns.at(-1)?.message,
        }))}
      />
      <main className="main">
        {peer || friend || selected === 'agent' ? (
          <ChatView
            key={selected}
            session={direct}
            peer={peer}
            now={now}
            link={link}
            friend={friend}
            agentName={agentName}
            personal={!!personal}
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
                <button className="btn" data-testid="new-friend" onClick={() => preferences('new')}>
                  新建虚拟好友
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
                <button className="btn" onClick={() => preferences('model')}>
                  模型与虚拟好友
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
          {panel === 'Friday 设置' && (
            <PersonalSettings
              state={personal!}
              initial={tab}
              friendId={friend?.id ?? 'default'}
              onChange={update}
              onRemote={() => show('连接 Agent')}
            />
          )}
          {(panel === '连接 Agent' || panel === 'Agent 设置') && (
            <Connect
              link={remote}
              onChange={(value) => {
                reset('agent')
                linkTo(value)
                open('agent')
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
