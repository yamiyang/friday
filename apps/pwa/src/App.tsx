import { useEffect, useRef, useState } from 'react'
import type { Direct, DirectState } from './direct'
import { runAgent, approve } from './agent'
import { Add, Connect, Invite, Modal, Profile, type Connection } from './Dialogs'
import { CopyButton } from './Thread'
import { beginTurn, progress, type Turn } from './timeline'
import { Sidebar } from './components/Sidebar'
import { ChatView } from './components/ChatView'

type Panel =
  | '新建聊天'
  | '我的邀请链接'
  | '我的资料与设置'
  | '连接 Agent'
  | 'Agent 设置'
  | '联系人信息'

export function App({ direct, reload }: { direct: Direct; reload: () => void }) {
  const [link, linkTo] = useState<Connection>()
  const [snapshot, setSnapshot] = useState<DirectState>({ connected: false, peers: [] })
  const [selected, setSelected] = useState<string>()
  const [panel, show] = useState<Panel>()
  const [invite, setInvite] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [busy, setBusy] = useState(false)
  const [toast, notify] = useState('')
  const [session, newSession] = useState(() => crypto.randomUUID())
  const running = useRef<AbortController | null>(null)
  const peer = snapshot.peers.find((p) => p.pubkey === selected)
  const now = new Date()
  function reset() {
    running.current?.abort()
    running.current = null
    setTurns([])
    setBusy(false)
    newSession(crypto.randomUUID())
  }
  function open(id?: string) {
    setSelected(id)
    show(undefined)
    notify('')
  }
  function settings() {
    if (peer) show('联系人信息')
    else show(link ? 'Agent 设置' : '连接 Agent')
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
      running.current?.abort()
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
    if (running.current) return false
    const control = new AbortController()
    running.current = control
    setBusy(true)
    setTurns((old) => [...old, beginTurn(message)])
    const push = (e: Parameters<typeof progress>[1]) => {
      if (running.current === control)
        setTurns((old) => [...old.slice(0, -1), progress(old.at(-1)!, e)])
    }
    // Accept the prompt into the visible timeline immediately. The stream can outlive this view.
    void runAgent(link.config, session, message, push, control.signal)
      .catch(() => push({ type: 'error', code: control.signal.aborted ? 'STOP' : 'NETWORK' }))
      .finally(() => {
        if (running.current === control) {
          running.current = null
          setBusy(false)
        }
      })
    return true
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
        connected={!!link}
        busy={busy}
        lastPrompt={turns.at(-1)?.message}
      />
      <main className="main">
        {peer || selected === 'agent' ? (
          <ChatView
            key={selected}
            session={direct}
            peer={peer}
            now={now}
            link={link}
            turns={turns}
            notify={notify}
            onBack={() => open()}
            onSettings={settings}
            onReset={reset}
            onStop={busy ? () => running.current!.abort() : undefined}
            ask={ask}
            vote={(id, allow) => approve(link!.config, session, id, allow)}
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
          {(panel === '连接 Agent' || panel === 'Agent 设置') && (
            <Connect
              link={link}
              onChange={(value) => {
                reset()
                linkTo(value)
                close()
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
