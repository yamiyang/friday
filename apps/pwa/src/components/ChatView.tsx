import { scene } from '../muser/scene'
import { Fragment, useLayoutEffect, useMemo, useRef, type RefObject, type ReactNode } from 'react'
import { BeingPanel } from './BeingPanel'
import { Activity, History, Settings, SquarePen } from 'lucide'
import { HistoryDialog } from './HistoryDialog'
import type { Direct, DirectState } from '../direct'
import type { HistoryControls } from '../conversations'
import { agentSeed } from '../personal'
import type { Connection } from '../Dialogs'
import { AgentTurn } from '../Thread'
import type { Turn } from '../timeline'
import { dayLabel, shortNpub } from '../lib/format'
import { Avatar } from './Avatar'
import { Composer } from './Composer'
import { MessageItem } from './MessageItem'
import { Icon } from './Icon'

export const PAGE_SIZE = 50

type Peer = DirectState['peers'][number]
interface ChatViewProps {
  session: Direct
  agent?: { id: string; name: string }
  onConfigure?: () => void
  peer?: Peer
  now: Date
  link?: Connection
  turns: Turn[]
  history?: HistoryControls
  onBack(): void
  onSettings(): void
  onReset(): void
  onStop?: () => void
  ask(text: string): Promise<boolean>
  vote(id: string, allow: boolean): Promise<void>
  notify(text: string): void
}

// The same Friday layout, message controls and composer serve both transports.
type Scroll = {
  listRef: RefObject<HTMLDivElement | null>
  follow: RefObject<boolean>
  distanceFromEnd: RefObject<number | undefined>
}

// Canvas lays out after the React commit. Resolve the anchor against the new content height.
function scrollFromEnd(el: HTMLDivElement, distance = 0) {
  if ('anchor' in el) el.anchor = distance
  else el.scrollTop = el.scrollHeight - distance
}

function Messages({
  listRef,
  follow,
  distanceFromEnd,
  lastId,
  history,
  turns,
  peer,
  children,
}: Scroll &
  Pick<ChatViewProps, 'turns' | 'history' | 'peer'> & { lastId?: string; children: ReactNode }) {
  useLayoutEffect(() => {
    const el = listRef.current!
    scrollFromEnd(el)
  }, [lastId])
  useLayoutEffect(() => {
    const el = listRef.current!
    if (history?.read === 'loading') return
    if (distanceFromEnd.current !== undefined) {
      scrollFromEnd(el, distanceFromEnd.current)
      distanceFromEnd.current = undefined
    } else if (!peer && follow.current) scrollFromEnd(el)
  }, [turns, peer, history?.read])

  return (
    <div
      className="messages"
      ref={listRef}
      onScroll={(e) => {
        const el = e.currentTarget
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64
      }}
    >
      {children}
    </div>
  )
}

export function ChatView(props: ChatViewProps) {
  const { peer, agent, history, session } = props
  const listRef = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const distanceFromEnd = useRef<number>(undefined)
  const target = peer ? peer.pubkey : agent!.id
  // Keep drafts written before the first Agent entered the roster.
  const draftKey = history?.session
    ? target + '/' + history.session
    : target === 'default'
      ? 'agent'
      : target
  const draft = useMemo(() => session.draft(draftKey), [session, draftKey])
  return <Conversation {...props} {...{ listRef, follow, distanceFromEnd, draft, target }} />
}

type ConversationState = {
  panel: 'being' | 'history' | undefined
  limit: number
  replyTo: Peer['messages'][number] | undefined
  contactName: string
}
const Conversation = scene<
  ChatViewProps & Scroll & { draft: ReturnType<Direct['draft']>; target: string },
  ConversationState
>(
  () => ({ panel: undefined, limit: PAGE_SIZE, replyTo: undefined, contactName: '' }),
  (
    {
      session,
      agent,
      onConfigure,
      peer,
      now,
      link,
      turns,
      history,
      onBack,
      onSettings,
      onReset,
      onStop,
      ask,
      vote,
      notify,
      listRef,
      follow,
      distanceFromEnd,
      draft,
      target,
    },
    { panel, limit, replyTo, contactName },
    patch,
  ) => {
    const showHistory = panel === 'history'
    const showBeing = panel === 'being'
    const { name: title } = peer ?? agent!
    const restoring = !!history?.read && !turns.length
    const messages = peer?.messages.slice(-limit) ?? []
    const lastId = messages.at(-1)?.id
    function readOlder() {
      const el = listRef.current!
      if (turns.length) distanceFromEnd.current = el.scrollHeight - el.scrollTop
      history!.older()
    }

    const nameOf = (mine: boolean) => (mine ? '我' : title)
    const byId = new Map(messages.map((m) => [m.id, m]))
    const copy = async (text: string) => {
      try {
        await navigator.clipboard.writeText(text)
        notify('已复制')
      } catch {
        notify('复制失败')
      }
    }
    const acceptContact = async () => {
      try {
        await session.add(target, contactName.trim() || undefined)
        notify('已添加为联系人')
      } catch {
        notify('无法接受请求')
      }
    }
    const send = async (text: string) => {
      follow.current = true
      if (!peer) return ask(text)
      try {
        await session.send(target, text, replyTo?.id)
        patch({ replyTo: undefined })
        return true
      } catch {
        notify('发送失败，请重试')
        return false
      }
    }

    return (
      <div className="chat" data-muser="conversation">
        <header className="chat-head">
          <button type="button" className="icon-btn back" aria-label="返回" onClick={onBack}>
            ←
          </button>
          <Avatar seed={peer ? target : agentSeed(target)} size={40} />
          <div className="chat-title">
            <h2 title={title}>{title}</h2>
            <div className="chat-subtitle">
              {peer ? (
                <span className="chat-subtitle-text muted">
                  ID: {shortNpub(target)} · 端到端加密
                </span>
              ) : (
                <span className={onStop ? 'agent-activity' : 'chat-subtitle-text muted'}>
                  {onStop ? '正在处理…' : link ? link.info.model : '未连接'}
                </span>
              )}
            </div>
          </div>
          <div className="chat-head-actions">
            {history && (
              <button
                type="button"
                className="icon-btn being-toggle"
                aria-label="Being 状态"
                title="Being 状态"
                aria-expanded={showBeing}
                onClick={() => patch({ panel: 'being' })}
              >
                <Icon icon={Activity} size={18} />
              </button>
            )}
            {history && (
              <button
                type="button"
                className="icon-btn"
                aria-label="历史对话"
                title="历史对话"
                aria-expanded={showHistory}
                disabled={!!onStop || history.read === 'loading'}
                onClick={() => patch({ panel: 'history' })}
              >
                <Icon icon={History} size={18} />
              </button>
            )}
            {!peer && link && (
              <button
                type="button"
                className="icon-btn"
                aria-label="新对话"
                title="新对话"
                onClick={onReset}
              >
                <Icon icon={SquarePen} size={18} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label={peer ? '联系人信息' : 'Being 设置'}
              title={peer ? '联系人信息' : 'Being 设置'}
              onClick={onSettings}
            >
              <Icon icon={Settings} size={18} />
            </button>
          </div>
        </header>

        {showBeing && history && (
          <BeingPanel
            agent={target}
            name={title}
            session={history.session}
            close={() => patch({ panel: undefined })}
          />
        )}
        {showHistory && history && (
          <HistoryDialog
            agent={target}
            current={history.session}
            now={now}
            onClose={() => patch({ panel: undefined })}
            onSelect={(id) => {
              patch({ panel: undefined })
              if (id !== history.session) {
                follow.current = true
                history.load(id)
              }
            }}
            onDeleted={(id) => {
              history.forget(id)
              try {
                session.draft(target + '/' + id).write('')
              } catch {
                notify('对话已删除，无法清除本地草稿。')
              }
            }}
          />
        )}

        {peer?.request && (
          <div className="request-banner">
            <p>
              <strong>对方不在你的联系人中。</strong>
              确认认识对方后再添加；不要打开可疑链接，也不要透露密钥或助记词。
            </p>
            <div className="request-actions">
              <input
                placeholder="备注名（可选）"
                aria-label="备注名"
                value={contactName}
                onChange={(e) => patch({ contactName: e.target.value })}
              />
              <button
                type="button"
                data-testid="accept"
                className="btn primary small"
                onClick={acceptContact}
              >
                添加为联系人
              </button>
            </div>
          </div>
        )}

        <Messages {...{ listRef, follow, distanceFromEnd, lastId, history, turns, peer }}>
          {history?.read === 'loading' && (
            <p className="load-more muted" role="status">
              正在读取历史消息…
            </p>
          )}
          {history?.read === 'failed' && (
            <div className="row-center">
              <span role="alert">无法读取历史消息。</span>
              <button type="button" className="btn small" onClick={readOlder} disabled={!!onStop}>
                重试
              </button>
            </div>
          )}
          {history?.before !== undefined && !history.read && (
            <button
              type="button"
              className="btn ghost small load-more"
              onClick={readOlder}
              disabled={!!onStop}
            >
              加载更早的消息
            </button>
          )}
          {peer && peer.messages.length > limit && (
            <button
              type="button"
              className="btn ghost small load-more"
              onClick={() => patch({ limit: limit + PAGE_SIZE })}
            >
              加载更早的消息
            </button>
          )}
          {peer && messages.length === 0 && (
            <div className="chat-empty">
              <p>消息经过端到端加密，只有会话成员可以阅读。</p>
              <p className="muted">发一句问候开始聊天吧。</p>
            </div>
          )}
          {messages.map((m, i) => {
            const prev = messages[i - 1]
            const day = dayLabel(m.time / 1000, now)
            const showDay = !prev || dayLabel(prev.time / 1000, now) !== day
            const replied = m.replyTo ? byId.get(m.replyTo) : undefined
            return (
              <Fragment key={m.id}>
                {showDay && <div className="day">{day}</div>}
                <MessageItem
                  message={{ ...m, createdAt: m.time / 1000 }}
                  mine={m.mine}
                  pending={m.pending}
                  replied={replied && { name: nameOf(replied.mine), text: replied.text }}
                  onReply={() => patch({ replyTo: m })}
                  onCopy={() => copy(m.text)}
                />
              </Fragment>
            )
          })}
          {!restoring && !peer && !turns.length && (
            <div className="chat-empty">
              {link ? (
                <p>已连接 {link.info.name}，发一条消息开始对话。</p>
              ) : (
                <>
                  <p>
                    {onConfigure
                      ? `配置模型后即可与 ${title} 对话。`
                      : '连接自己的 Friday Being，开始对话。'}
                  </p>
                  <div className="row-center">
                    <button
                      className="btn primary small"
                      data-testid="connect"
                      onClick={onConfigure ?? onSettings}
                    >
                      {onConfigure ? '配置模型' : '连接 Being'}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
          {!peer &&
            turns.map((turn, i) => {
              const day = dayLabel(turn.createdAt, now)
              const answer = turn.parts
                .flatMap((p) => (p.type === 'text' ? [p.text] : []))
                .join('\n')
              return (
                <Fragment key={i}>
                  {(!i || dayLabel(turns[i - 1]!.createdAt, now) !== day) && (
                    <div className="day">{day}</div>
                  )}
                  <MessageItem
                    mine
                    message={{ id: 'prompt-' + i, createdAt: turn.createdAt, text: turn.message }}
                    onCopy={() => copy(turn.message)}
                  />
                  <MessageItem
                    mine={false}
                    message={{ id: 'answer-' + i, createdAt: turn.createdAt, text: answer }}
                    onCopy={answer ? () => copy(answer) : undefined}
                  >
                    <AgentTurn turn={turn} vote={vote} reuse={send} stop={onStop} reply={ask} />
                  </MessageItem>
                </Fragment>
              )
            })}
        </Messages>
        {!restoring && !peer?.request && (
          <Composer
            maxLength={history ? 4096 : 12000}
            draft={draft}
            sendDisabled={history?.read === 'loading' || showHistory || showBeing}
            reply={replyTo && { name: nameOf(replyTo.mine), text: replyTo.text.slice(0, 80) }}
            onCancelReply={() => patch({ replyTo: undefined })}
            onSend={send}
            onStop={peer ? undefined : onStop}
          />
        )}
      </div>
    )
  },
)
