import { useEffect, useRef, useState, type FormEvent } from 'react'
import { LockKeyhole, TriangleAlert } from 'lucide-react'
import {
  loadBody,
  transferBody,
  type AgentProfile,
  type BodyMode,
  type BodySettings,
} from './personal'

const modes: { id: BodyMode; title: string; text: string }[] = [
  { id: 'shared', title: '共享', text: '常规读写和查看命令自动执行，敏感操作需要你确认。' },
  { id: 'private', title: '完全授权', text: '所有文件修改和终端命令都自动执行，不再询问。' },
  { id: 'borrowed', title: '租借', text: '每次操作都需要你确认，到期后自动收回。' },
]
const leases = [
  { hours: 1, label: '1 小时' },
  { hours: 8, label: '8 小时' },
  { hours: 24, label: '1 天' },
  { hours: 168, label: '7 天' },
  { hours: 720, label: '30 天' },
]

function describe({ available, active, policy }: BodySettings) {
  if (!available) return '本次启动已停用本机工作区。保存的模式会在重新启用后生效。'
  if (!policy) return '无法读取已保存的模式，权限已关闭。请重新选择并保存。'
  const { title } = modes.find((mode) => mode.id === policy.relationship)!
  if (policy.relationship !== 'borrowed') return '当前模式：' + title
  if (!active) return '租期已结束，不能再使用这台电脑。'
  return '当前模式：租借，' + new Date(policy.expiresAt).toLocaleString('zh-CN') + ' 到期'
}

// Being names are unique on this computer, so each one carries its own transfer.
export function BodyPanel({ agent }: { agent: AgentProfile }) {
  const [settings, update] = useState<BodySettings>()
  const [mode, choose] = useState<BodyMode>('shared')
  const [hours, setHours] = useState(8)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const mounted = useRef(false)
  async function run(action: () => Promise<BodySettings>, failure: string) {
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      const next = await action()
      if (!mounted.current) return false
      update(next)
      if (next.policy) choose(next.policy.relationship)
      return true
    } catch {
      if (mounted.current) setError(failure)
      return false
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  const load = () => run(() => loadBody(agent.id), '无法读取本机权限，请检查 Chat 服务后重试。')
  useEffect(() => {
    mounted.current = true
    void load()
    return () => {
      mounted.current = false
    }
  }, [])
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const done = await run(
      () => transferBody(agent.id, mode, mode === 'borrowed' ? hours : undefined),
      '保存失败，权限没有改变。请检查 Chat 服务后重试。',
    )
    if (done) setSaved(true)
  }
  const alert = error && (
    <p className="error" role="alert">
      {error}
    </p>
  )
  if (!settings)
    return (
      <section className="personal-form body-panel" aria-label="本机权限" aria-busy={busy}>
        <h3>本机权限</h3>
        {alert || <p className="muted">正在读取本机权限…</p>}
        {error && (
          <button type="button" className="btn" onClick={() => void load()}>
            重试
          </button>
        )}
      </section>
    )
  return (
    <form
      className="personal-form body-panel"
      aria-label="本机权限"
      onSubmit={submit}
      aria-busy={busy}
    >
      <h3>本机权限</h3>
      <div className="profile-host">
        <strong>{describe(settings)}</strong>
        <span className="body-root">工作目录：{settings.root}</span>
        {!settings.terminal && <p>终端已在启动时停用，只能使用文件工具。</p>}
      </div>
      <fieldset className="body-modes" disabled={busy}>
        <legend>{agent.name} 可以怎样使用这台电脑</legend>
        {modes.map(({ id, title, text }) => (
          <label key={id} className={mode === id ? 'body-mode active' : 'body-mode'}>
            <input
              type="radio"
              name="mode"
              value={id}
              checked={mode === id}
              onChange={() => {
                choose(id)
                setSaved(false)
              }}
            />
            <span>
              <strong>{title}</strong>
              <small>{text}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {mode === 'borrowed' && (
        <label className="field">
          租期（从保存时算起）
          <select
            value={hours}
            disabled={busy}
            onChange={(event) => {
              setHours(Number(event.target.value))
              setSaved(false)
            }}
          >
            {leases.map((lease) => (
              <option key={lease.hours} value={lease.hours}>
                {lease.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {mode === 'private' && (
        <p className="body-warning">
          <TriangleAlert size={14} aria-hidden />
          终端命令以你的账户权限运行，可以访问工作目录之外的文件。
        </p>
      )}
      <p className="personal-note">
        <LockKeyhole size={14} aria-hidden />
        只对 {agent.name} 生效，终端中的同名 Being
        也使用此权限。从下一条消息开始生效，并重新开始对话上下文，长期记忆不变。
      </p>
      {alert}
      {saved && (
        <p className="body-saved" role="status">
          已保存
        </p>
      )}
      <div className="personal-actions">
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? '处理中…' : '保存权限'}
        </button>
      </div>
    </form>
  )
}
