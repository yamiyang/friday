import { useEffect, useState, type FormEvent } from 'react'
import {
  ChevronDown,
  Cloud,
  Container,
  LockKeyhole,
  Monitor,
  Server,
  TriangleAlert,
} from 'lucide-react'
import {
  loadBodies,
  transferBody,
  type AgentProfile,
  type BodyMode,
  type BodySettings,
} from './personal'

const modes: { id: BodyMode; title: string; text: string }[] = [
  { id: 'none', title: '不授权', text: '不能使用这个 Body。' },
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
const kinds = {
  local: { label: '本机', Icon: Monitor, missing: '' },
  docker: {
    label: 'Docker 容器',
    Icon: Container,
    missing: '这台电脑没有安装 Docker。权限可以先保存，安装后生效。',
  },
  ssh: {
    label: 'SSH 主机',
    Icon: Server,
    missing: '这台电脑没有可用的 SSH 客户端。权限可以先保存，安装后生效。',
  },
  remote: {
    label: '远程 Worker',
    Icon: Cloud,
    missing: '还没有设置远程 Worker 地址。请先设置 FRIDAY_BODY_URL 并重启 Chat，再授权。',
  },
}

function summary({ policy }: BodySettings) {
  if (!policy) return '需要重新选择'
  if (policy.relationship !== 'borrowed')
    return modes.find((mode) => mode.id === policy.relationship)!.title
  if (policy.expiresAt <= Date.now()) return '租期已结束'
  const until = new Date(policy.expiresAt).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
  return '租借至 ' + until
}

function BodyItem({
  agent,
  body,
  enabled,
  onChange,
}: {
  agent: AgentProfile
  body: BodySettings
  enabled: boolean
  onChange: (bodies: BodySettings[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [mode, choose] = useState<BodyMode>(body.policy?.relationship ?? 'none')
  const [hours, setHours] = useState(8)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<'saved' | 'failed'>()
  const { label, Icon, missing } = kinds[body.type]
  const local = body.type === 'local'
  const place = body.root ?? body.target
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setResult(undefined)
    try {
      const lease = mode === 'borrowed' ? hours : undefined
      onChange(await transferBody(agent.id, body.name, mode, lease))
      setResult('saved')
    } catch {
      setResult('failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="body-item">
      <button
        type="button"
        className="body-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon size={18} aria-hidden />
        <span className="body-name">
          <strong>{body.name}</strong>
          <small>{place ? label + ' · ' + place : label}</small>
        </span>
        <span className={body.active ? 'body-status active' : 'body-status'}>{summary(body)}</span>
        <ChevronDown size={16} aria-hidden />
      </button>
      {open && (
        <form
          className="personal-form"
          aria-label={body.name + ' 的权限'}
          aria-busy={busy}
          onSubmit={submit}
        >
          {!body.policy && (
            <p className="body-warning">无法读取已保存的权限，这个 Body 已关闭。请重新选择。</p>
          )}
          {enabled && !body.available && <p className="muted small">{missing}</p>}
          {!body.terminal && (
            <p className="muted small">
              {local
                ? '终端已在启动时停用，只能使用文件工具。'
                : '终端默认关闭，只能使用文件工具。启动 Chat 前设置 FRIDAY_BODY_EXEC=1 可开启。'}
            </p>
          )}
          {!local && <p className="muted small">这里的文件是临时的，重启后可能清空。</p>}
          <fieldset className="body-modes" disabled={busy}>
            <legend>
              {agent.name} 可以怎样使用 {body.name}
            </legend>
            {modes.map(({ id, title, text }) => (
              <label key={id} className={mode === id ? 'body-mode active' : 'body-mode'}>
                <input
                  type="radio"
                  name="mode"
                  value={id}
                  checked={mode === id}
                  onChange={() => {
                    choose(id)
                    setResult(undefined)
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
                  setResult(undefined)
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
          {mode === 'private' && local && (
            <p className="body-warning">
              <TriangleAlert size={14} aria-hidden />
              终端命令以你的账户权限运行，可以访问工作目录之外的文件。
            </p>
          )}
          {result === 'failed' && (
            <p className="error" role="alert">
              保存失败，权限没有改变。请检查 Chat 服务后重试。
            </p>
          )}
          <div className="body-save">
            {result === 'saved' && (
              <p className="body-saved" role="status">
                已保存
              </p>
            )}
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? '保存中…' : '保存权限'}
            </button>
          </div>
        </form>
      )}
    </li>
  )
}

// Being names are unique on this computer, so each one carries its own transfers.
export function BodyPanel({ agent }: { agent: AgentProfile }) {
  const [bodies, update] = useState<BodySettings[]>()
  const [failed, setFailed] = useState(false)
  async function load() {
    setFailed(false)
    try {
      update(await loadBodies(agent.id))
    } catch {
      setFailed(true)
    }
  }
  useEffect(() => {
    void load()
  }, [])
  // This computer needs no setup, so it is only unavailable when the host disabled every Body.
  const enabled = !bodies?.some((body) => body.type === 'local' && !body.available)
  return (
    <section className="personal-form body-panel" aria-label="Body 权限">
      <h3>Body 权限</h3>
      {failed ? (
        <>
          <p className="error" role="alert">
            无法读取 Body 列表，请检查 Chat 服务后重试。
          </p>
          <button type="button" className="btn" onClick={() => void load()}>
            重试
          </button>
        </>
      ) : !bodies ? (
        <p className="muted">正在读取 Body 列表…</p>
      ) : (
        <>
          <p className="muted small">
            {agent.name} 可以同时使用多个 Body，每个 Body 的权限单独设置。
          </p>
          {!enabled && (
            <p className="body-warning">本次启动已停用所有 Body。保存的权限会在重新启用后生效。</p>
          )}
          <ul className="body-list">
            {bodies.map((body) => (
              <BodyItem
                key={body.name}
                agent={agent}
                body={body}
                enabled={enabled}
                onChange={update}
              />
            ))}
          </ul>
          <p className="muted small">在终端运行 friday body add 可以添加更多 Body。</p>
          <p className="personal-note">
            <LockKeyhole size={14} aria-hidden />
            只对 {agent.name} 生效，终端中的同名 Being
            也使用这些权限。从下一条消息开始生效，并重新开始对话上下文，长期记忆不变。
          </p>
        </>
      )}
    </section>
  )
}
