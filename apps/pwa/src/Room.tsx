import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ShieldCheck, Square } from 'lucide-react'
import { Dialog } from './components/Dialog'
import { Avatar } from './components/Avatar'
import { Markdown } from './components/Markdown'
import { CopyButton } from './Thread'
import { defaultProfile, type PersonalState } from './personal'
import { collaborate, type Timeline } from './collaboration'
import './room.css'

interface Props {
  visible: boolean
  state: PersonalState
  onCreate(): void
  onConfigure(): void
  onClose(): void
}
type Member = { id: string; name: string }
type Session = { topic: string; members: Member[]; budget: number }
const stageNames = { proposal: '提案', review: '互评', summary: '总结' }
const notices = {
  STOP: '已停止讨论',
  FAILED: '讨论未完成，请检查模型配置后重试。',
  TIMEOUT: '讨论超时，请减少成员或调用次数后重试。',
  BUSY: '服务繁忙、已有讨论进行中或本次讨论已提交，请稍后重试。',
  REVOKED: '访问权限或模型设置已变更，请重新连接并检查模型配置。',
  INVALID: '讨论数据无效，请检查成员、议题和服务版本。',
  NETWORK: '无法连接 Chat 服务，请检查网络后重试。',
  INCOMPLETE: '连接在讨论结束前中断，请重试。',
}
const seed = (id: string) => (id === 'default' ? 'friday-agent' : id)

function Results({
  session,
  feed,
  stop,
  retry,
  clear,
}: {
  session: Session
  feed: Timeline
  stop: () => void
  retry: () => void
  clear: () => void
}) {
  const { topic, members, budget } = session
  const { messages, result } = feed
  const name = (id: string) => members.find((m) => m.id === id)!.name
  const completed = messages.filter((m) => m.type !== 'working').length
  return (
    <section className="room room-output" data-testid="collaboration-result">
      <div className="room-progress" role="status">
        <div className="room-row">
          <strong>
            {!result ? '讨论中' : result.type === 'error' ? notices[result.code] : '讨论结束'}
          </strong>
          <small>
            {result?.type === 'done'
              ? result.calls + ' 次调用 · 输出约 ' + result.used + ' tokens'
              : completed + ' / ' + budget + ' 次调用'}
          </small>
        </div>
        <progress
          aria-label="调用进度"
          value={completed}
          max={result?.type === 'done' ? result.calls : budget}
        />
      </div>
      <div className="room-record">
        <div className="room-topic">{topic}</div>
        <ol className="room-timeline">
          {messages.map((message, index) => {
            const final = message.stage === 'summary'
            return (
              <li
                key={index}
                className={final ? 'room-final' : ''}
                data-testid={final ? 'collaboration-final' : undefined}
              >
                <div className="room-speaker">
                  <Avatar seed={seed(message.agent)} size={28} />
                  <strong>{name(message.agent)}</strong>
                  <span className="badge">{stageNames[message.stage]}</span>
                  {message.target && <small>回应 {name(message.target)}</small>}
                </div>
                {message.type === 'post' ? (
                  <div data-testid="collaboration-post" className="room-post">
                    <Markdown text={message.text!} />
                    {final && <CopyButton value={message.text!} label="复制总结" />}
                  </div>
                ) : (
                  <p className="muted">
                    {message.type === 'pass' ? '本轮未发言' : result ? '已中止' : '思考中…'}
                  </p>
                )}
              </li>
            )
          })}
        </ol>
      </div>
      <div className="room-actions">
        {result ? (
          <>
            <button type="button" className="btn" onClick={clear}>
              新讨论
            </button>
            {result.type === 'error' && (
              <button type="button" className="btn primary" onClick={retry}>
                调整重试
              </button>
            )}
          </>
        ) : (
          <button
            type="button"
            data-testid="collaboration-stop"
            className="btn danger"
            onClick={stop}
          >
            <Square size={13} aria-hidden />
            停止讨论
          </button>
        )}
      </div>
    </section>
  )
}

export function Collaboration({ visible, state, onCreate, onConfigure, onClose }: Props) {
  const [topic, setTopic] = useState('')
  const [selected, select] = useState<string[]>()
  const [roles, setRoles] = useState<Record<string, string>>({})
  const [leader, lead] = useState('')
  const [extra, setExtra] = useState(0)
  const [session, record] = useState<Session>()
  const [feed, update] = useState<Timeline>({ messages: [] })
  const control = useRef<AbortController | null>(null)
  // Closing or navigating away stops further calls. Finished discussions live in this tab only.
  useEffect(() => () => control.current?.abort(), [visible])
  if (!visible) return null
  const people = [state.primary ?? defaultProfile, ...state.friends].map(({ id, name }) => ({
    id,
    name,
  }))
  const chosen = selected ?? people.slice(0, 2).map((m) => m.id)
  const group = people.filter((m) => chosen.includes(m.id))
  const count = group.length
  const author = group.find((m) => m.id === leader) ?? group[0]
  const reviews = Math.min(extra, count)
  const budget = count + reviews + 1
  const ready = count >= 2 && count <= 5 && !!topic.trim()

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!ready || control.current) return
    const members = [author!, ...group.filter((m) => m !== author)]
    const run = { topic: topic.trim(), members, budget }
    const controller = new AbortController()
    control.current = controller
    record(run)
    update({ messages: [] })
    void collaborate(
      {
        id: crypto.randomUUID(),
        topic: run.topic,
        budget,
        members: members.map(({ id }) => ({ id, role: roles[id] ?? '' })),
      },
      update,
      controller.signal,
    ).finally(() => {
      control.current = null
    })
  }
  function clear() {
    record(undefined)
    update({ messages: [] })
    setTopic('')
    select(undefined)
    setRoles({})
    lead('')
    setExtra(0)
  }

  return (
    <Dialog title="协作讨论" wide onClose={onClose} busy={!!session && !feed.result}>
      {session ? (
        <Results
          session={session}
          feed={feed}
          clear={clear}
          retry={() => record(undefined)}
          stop={() => control.current!.abort()}
        />
      ) : !state.model ? (
        <section className="stack">
          <p>请先为协作讨论配置模型。</p>
          <button className="btn primary" onClick={onConfigure}>
            配置模型
          </button>
        </section>
      ) : people.length < 2 ? (
        <section className="stack">
          <p>讨论需要至少两位成员。创建一位虚拟好友与 {people[0]!.name} 一起讨论。</p>
          <button className="btn primary" onClick={onCreate}>
            新建虚拟好友
          </button>
        </section>
      ) : (
        <form className="room" onSubmit={start}>
          <label className="field">
            讨论议题
            <textarea
              rows={3}
              maxLength={3000}
              placeholder="希望大家一起解决什么问题？"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              data-testid="collaboration-topic"
            />
          </label>
          <fieldset className="room-members">
            <legend>
              选择成员 <small>2–5 位 · 已选 {count} 位</small>
            </legend>
            <div>
              {people.map(({ id, name }) => {
                const checked = chosen.includes(id)
                return (
                  <label key={id}>
                    <input
                      data-testid="collaboration-member"
                      type="checkbox"
                      checked={checked}
                      disabled={!checked && count >= 5}
                      onChange={(e) =>
                        select(
                          e.target.checked ? [...chosen, id] : chosen.filter((key) => key !== id),
                        )
                      }
                    />
                    <Avatar seed={seed(id)} size={22} />
                    <span>{name}</span>
                  </label>
                )
              })}
            </div>
          </fieldset>
          {count >= 2 && (
            <>
              <div className="room-roles">
                <span>
                  临时角色 <small>选填 · 仅填写可公开的内容</small>
                </span>
                {group.map(({ id, name }) => (
                  <label key={id}>
                    <span>{name}</span>
                    <input
                      aria-label={name + ' 的临时角色'}
                      data-testid="collaboration-role"
                      maxLength={240}
                      value={roles[id] ?? ''}
                      placeholder="例如，从用户视角评估风险"
                      onChange={(e) => setRoles({ ...roles, [id]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
              <div className="room-options">
                <label className="field">
                  总结人
                  <select
                    data-testid="collaboration-summary"
                    value={author!.id}
                    onChange={(e) => lead(e.target.value)}
                  >
                    {group.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  最多 {budget} 次模型调用
                  <input
                    type="range"
                    aria-label="模型调用上限"
                    min={count + 1}
                    max={2 * count + 1}
                    step={1}
                    value={budget}
                    onChange={(e) => setExtra(Number(e.target.value) - count - 1)}
                    data-testid="collaboration-budget"
                  />
                </label>
              </div>
              <small>
                {count} 次提案 · {reviews} 次互评 · 1 次总结。费用按模型实际用量计算。
              </small>
            </>
          )}
          <div className="room-privacy">
            <ShieldCheck size={16} aria-hidden />
            <span>
              仅向模型发送议题、成员名称、临时角色和讨论内容。不带入私聊、私人设定或长期记忆，不调用工具。
            </span>
          </div>
          <div className="room-actions">
            <small>仅在当前页面保留结果</small>
            <button className="btn primary" disabled={!ready} data-testid="collaboration-start">
              开始讨论
            </button>
          </div>
        </form>
      )}
    </Dialog>
  )
}
