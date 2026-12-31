import { useEffect, useState, type ReactNode } from 'react'
import { Link2, KeyRound, LockKeyhole } from 'lucide-react'
import QRCode from 'qrcode'
import { restoreIdentity, type Direct } from './direct'
import { probe, type AgentConfig, type AgentInfo } from './agent'
import { CopyButton } from './Thread'
import { Avatar } from './components/Avatar'
import { Dialog } from './components/Dialog'

export type Connection = {
  config: AgentConfig
  info: Omit<AgentInfo, 'tools'> & { tools?: string[] }
}

export function Modal({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  return (
    <Dialog title={title} onClose={close}>
      {children}
    </Dialog>
  )
}

export function Connect({
  link,
  onChange,
}: {
  link?: Connection
  onChange: (v?: Connection) => void
}) {
  const [url, setUrl] = useState(location.origin + '/agent')
  const [token, setToken] = useState('')
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [abort] = useState(() => new AbortController())
  useEffect(() => () => abort.abort(), [abort])
  if (link)
    return (
      <section className="chat-form">
        <strong>{link.info.name}</strong>
        <code>{link.config.url}</code>
        <p>模型 · {link.info.model}</p>
        {link.info.tools && <p>可用工具 · {link.info.tools.join('、') || '仅对话'}</p>}
        <p>断开将清除本页的令牌和 Being 对话。</p>
        <button className="btn" onClick={() => onChange()}>
          断开连接
        </button>
      </section>
    )
  return (
    <form
      className="chat-form"
      onSubmit={async (e) => {
        e.preventDefault()
        const config = { url: url.trim(), token: token.trim() }
        setError(false)
        setBusy(true)
        try {
          const info = await probe(config, abort.signal)
          if (!abort.signal.aborted) onChange({ config, info })
        } catch {
          setError(true)
          setBusy(false)
        }
      }}
    >
      <p>连接自己的 Friday Being 网关。请输入服务地址，或使用反向代理提供的同源地址。</p>
      <label>
        服务地址
        <input
          required
          type="url"
          value={url}
          disabled={busy}
          onChange={(e) => setUrl(e.target.value)}
        />
      </label>
      <label>
        访问令牌
        <input
          required
          type="password"
          placeholder="FRIDAY_CHAT_TOKEN"
          data-testid="token"
          autoComplete="off"
          value={token}
          disabled={busy}
          onChange={(e) => setToken(e.target.value)}
        />
      </label>
      <p className="hint">
        <KeyRound />
        仅本页有效。请勿填入模型 API Key。Being 服务和模型提供方可读取发给它们的内容。
      </p>
      {error && <p role="alert">连接失败，请检查网关地址、令牌和允许的来源。</p>}
      <button className="btn primary" data-testid="connect-confirm" disabled={busy}>
        <Link2 />
        {busy ? '验证中…' : '验证并连接'}
      </button>
    </form>
  )
}

export function Invite({ link }: { link: string }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    void QRCode.toDataURL(link, { width: 380, margin: 2 }).then(setUrl, () => setUrl(''))
  }, [link])
  return (
    <section className="chat-form">
      <p>分享给想聊天的人。对方打开链接后，确认添加即可开始加密私聊。</p>
      {url && <img className="qr" alt="邀请二维码" src={url} />}
      <input
        aria-label="邀请链接"
        data-testid="invite-link"
        value={link}
        readOnly
        onFocus={(e) => e.target.select()}
      />
      <CopyButton value={link} label="复制邀请链接" />
    </section>
  )
}

export function Add({
  direct,
  invite,
  open,
}: {
  direct: Direct
  invite: string
  open: (id: string) => void
}) {
  const [id, setId] = useState(invite)
  const [alias, setAlias] = useState('')
  const [failed, fail] = useState(false)
  return (
    <form
      className="chat-form"
      onSubmit={async (e) => {
        e.preventDefault()
        try {
          open(await direct.add(id, alias))
        } catch {
          fail(true)
        }
      }}
    >
      <p>请通过可信渠道核对对方的公钥，双方需要使用同一消息中继。</p>
      <label>
        邀请链接或公钥
        <input
          required
          placeholder="https://… 或 npub1…"
          value={id}
          onChange={(e) => setId(e.target.value)}
        />
      </label>
      <label>
        备注名
        <input
          placeholder="可选，仅自己可见"
          maxLength={64}
          value={alias}
          onChange={(e) => setAlias(e.target.value)}
        />
      </label>
      {failed && <p role="alert">无法添加，请检查是否为有效的他人公钥或邀请链接。</p>}
      <button data-testid="add-confirm" className="btn primary">
        添加联系人
      </button>
    </form>
  )
}

export function Profile({
  direct,
  close,
  reload,
}: {
  direct: Direct
  close: () => void
  reload: () => void
}) {
  const [name, setName] = useState(direct.name)
  const [show, reveal] = useState(false)
  const [secret, enter] = useState('')
  const [failed, fail] = useState(false)
  return (
    <section className="chat-form">
      <div className="identity">
        <Avatar seed={direct.identity.pubkey} />
        <code>{direct.identity.npub}</code>
        <CopyButton value={direct.identity.npub} />
      </div>
      <label>
        我的昵称
        <input maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <button
        className="btn primary"
        disabled={!name.trim()}
        onClick={async () => {
          await direct.setName(name)
          close()
        }}
      >
        保存昵称
      </button>
      <p className="hint">
        <LockKeyhole />
        身份保存在本机。清理浏览器前请离线备份恢复密钥，切勿发送给任何人或 Being。
      </p>
      <button className="btn" onClick={() => reveal(!show)}>
        {show ? '隐藏' : '显示'}恢复密钥
      </button>
      {show && <code className="secret">{direct.backup()}</code>}
      <details>
        <summary>恢复已有身份</summary>
        <form
          className="chat-form"
          onSubmit={(e) => {
            e.preventDefault()
            try {
              restoreIdentity(secret)
              reload()
            } catch {
              fail(true)
            }
          }}
        >
          <p>
            此操作会替换当前身份并重新载入页面。请先备份当前密钥，联系人和历史记录可能无法恢复。
          </p>
          <input
            aria-label="恢复密钥"
            autoComplete="off"
            type="password"
            placeholder="助记词或 nsec"
            required
            value={secret}
            onChange={(e) => enter(e.target.value)}
          />
          <label className="consent">
            <input type="checkbox" required />
            确认替换此设备上的身份
          </label>
          {failed && <p role="alert">无效的恢复密钥</p>}
          <button className="btn">确认恢复</button>
        </form>
      </details>
    </section>
  )
}
