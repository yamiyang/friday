import { useState } from 'react'
import type { Direct, DirectState } from '../direct'
import { listTime, previewText, shortNpub } from '../lib/format'
import { Avatar } from './Avatar'

export const CONNECTION_LABEL = {
  online: '已连接',
  connecting: '连接中…',
  offline: '离线',
}

function lastLine(text: string, mine: boolean): string {
  const body = previewText(text)
  return mine ? `我：${body}` : body
}

export interface SidebarProps {
  direct: Direct
  snapshot: DirectState
  selectedId?: string
  now: Date
  onSelect(id: string): void
  onNew(): void
  onSettings(): void
  agentName?: string
  connected: boolean
  busy: boolean
  friends?: { id: string; name: string; busy: boolean; lastPrompt?: string }[]
  lastPrompt?: string
}

export function Sidebar({
  direct,
  snapshot,
  selectedId,
  now,
  onSelect,
  onNew,
  onSettings,
  agentName = 'Friday Agent',
  connected,
  busy,
  lastPrompt,
  friends = [],
}: SidebarProps) {
  const [query, setQuery] = useState('')
  const me = direct.identity.pubkey
  const connection = snapshot.connected ? 'online' : 'offline'
  const q = query.trim().toLowerCase()
  const items = [
    {
      type: 'agent',
      id: 'agent',
      title: agentName,
      seed: 'friday-agent',
      time: '',
      isRequest: false,
      preview: busy
        ? '正在处理…'
        : lastPrompt
          ? lastLine(lastPrompt, true)
          : connected
            ? '已连接'
            : '未连接',
      text: lastPrompt ?? '',
    },
    ...friends.map((f) => ({
      type: 'friend',
      id: f.id,
      title: f.name,
      seed: f.id,
      time: '',
      isRequest: false,
      preview: f.busy ? '正在处理…' : f.lastPrompt ? lastLine(f.lastPrompt, true) : '虚拟好友',
      text: f.lastPrompt ?? '',
    })),
    ...snapshot.peers.map((peer) => {
      const message = peer.messages.at(-1)
      return {
        type: 'peer',
        id: peer.pubkey,
        title: peer.name,
        seed: peer.pubkey,
        isRequest: peer.request,
        time: message ? listTime(message.time / 1000, now) : '',
        preview: message ? lastLine(message.text, message.mine) : '',
        text: message?.text ?? '',
      }
    }),
  ]
  const list = items.filter((c) => !q || `${c.title} ${c.text}`.toLowerCase().includes(q))

  return (
    <aside className="sidebar">
      <header className="side-head">
        <button
          type="button"
          className="me"
          data-testid="profile"
          onClick={onSettings}
          aria-label="我的资料与设置"
        >
          <Avatar seed={me} size={28} />
          <strong>{direct.name || shortNpub(me)}</strong>
          <span
            className={`conn-dot conn-${connection}`}
            title={CONNECTION_LABEL[connection]}
            aria-label={CONNECTION_LABEL[connection]}
          />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="新建聊天"
          title="新建聊天"
          onClick={onNew}
        >
          +
        </button>
      </header>
      <div className="search">
        <input
          type="search"
          placeholder="搜索会话"
          aria-label="搜索会话"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <nav className="conv-list" aria-label="会话列表">
        {list.length === 0 && <p className="conv-empty">没有匹配的会话</p>}
        {list.map((c) => (
          <button
            type="button"
            key={c.id}
            data-testid={c.type}
            className={c.id === selectedId ? 'conv active' : 'conv'}
            onClick={() => onSelect(c.id)}
          >
            <Avatar seed={c.seed} size={36} />
            <span className="conv-body">
              <span className="conv-top">
                <span className="conv-title">{c.title}</span>
                <span className="conv-time">{c.time}</span>
              </span>
              <span className="conv-bottom">
                <span className="conv-preview">{c.preview}</span>
                {c.type !== 'peer' && (
                  <span className="badge">{c.type === 'agent' ? 'Agent' : 'AI'}</span>
                )}
                {c.isRequest && <span className="badge tone-warning">陌生人</span>}
              </span>
            </span>
          </button>
        ))}
      </nav>
    </aside>
  )
}
