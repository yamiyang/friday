import { useId, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ChevronRight, Link2, LockKeyhole, Plus } from 'lucide-react'
import { Avatar } from './components/Avatar'
import { AutoMemory } from './AutoMemory'
import {
  availableGrants,
  agentSeed,
  inheritModel,
  deleteAgent,
  resetModel,
  saveAgent,
  saveModel,
  type AgentProfile,
  type PersonalState,
} from './personal'
import './settings.css'

type Props = {
  state: PersonalState
  initial: 'model' | 'agents' | 'new'
  agentId?: string
  onChange: (state: PersonalState, changedId?: string) => void
  onRemote: () => void
}
type Screen = 'model' | 'agents' | AgentProfile
const limit = 21
const createAgent = (): AgentProfile => ({
  id: crypto.randomUUID(),
  name: '',
  gender: '',
  persona: '',
})

function validEndpoint(value: string) {
  if (!/^https?:\/\/[^\s/?#\\]+(?:\/[^\s?#\\]*)?$/i.test(value) || !URL.canParse(value))
    return false
  const url = new URL(value)
  return (
    !url.username &&
    !url.password &&
    (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
}

type ActionsProps = {
  agentName?: string
  model?: boolean
  onManual?: () => void
  busy: boolean
  onRemove?: () => void
  error: string
}
function Actions({ model, agentName, busy, onManual, onRemove, error }: ActionsProps) {
  const [confirm, setConfirm] = useState(false)
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {confirm ? (
        <div className="personal-confirm">
          <p>
            {model
              ? '仅断开 Chat 的模型连接并清除 Chat 单独保存的密钥。不会修改本机 Friday Agent 的配置。'
              : `确定删除「${agentName}」及其历史对话、模型上下文、角色设定和长期记忆？工作区文件将保留。此操作无法撤销。`}
          </p>
          <div className="row-end">
            <button type="button" className="btn" onClick={() => setConfirm(false)}>
              取消
            </button>
            <button type="button" className="btn danger" onClick={onRemove}>
              {model ? '确认清除' : '确认删除'}
            </button>
          </div>
        </div>
      ) : (
        <div className="personal-actions">
          {onRemove && (
            <button type="button" className="btn ghost danger" onClick={() => setConfirm(true)}>
              {model ? '清除配置' : '删除 Agent'}
            </button>
          )}
          {onManual ? (
            <button type="button" className="btn primary" onClick={onManual}>
              手动配置
            </button>
          ) : (
            <button
              type="submit"
              className="btn primary"
              data-testid={model ? 'save-model' : 'save-agent'}
              disabled={busy}
            >
              {busy ? '保存中…' : model ? '保存并启用' : '保存并聊天'}
            </button>
          )}
        </div>
      )}
    </>
  )
}

function AgentList({
  agents,
  open,
}: {
  agents: AgentProfile[]
  open: (agent: AgentProfile) => void
}) {
  return (
    <section className="personal-list">
      <div className="personal-heading">
        <span className="muted small">
          {agents.length} / {limit} 个 Agent
        </span>
        <button
          type="button"
          className="btn primary"
          disabled={agents.length >= limit}
          onClick={() => open(createAgent())}
        >
          <Plus size={15} aria-hidden />
          新建 Agent
        </button>
      </div>
      {agents.length === 0 ? (
        <div className="profile-host">
          <strong>还没有 Agent</strong>
          <p>创建 Agent 时只需填写名字。你可以随时补充角色设定、长期记忆和工具权限。</p>
        </div>
      ) : (
        <>
          <p className="muted small">每个 Agent 都有独立的角色设定、长期记忆和工具权限。</p>
          <ul>
            {agents.map((agent) => (
              <li key={agent.id}>
                <button
                  type="button"
                  className="personal-contact"
                  aria-label={'编辑 ' + agent.name}
                  onClick={() => open(agent)}
                >
                  <Avatar seed={agentSeed(agent.id)} size={36} />
                  <span>
                    <strong>{agent.name}</strong>
                    <small>{agent.persona || '未填写角色设定'}</small>
                  </span>
                  <ChevronRight size={16} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

function ProfileAccess({
  state,
  draft,
  update,
}: {
  state: PersonalState
  draft: AgentProfile
  update: (next: AgentProfile) => void
}) {
  const { catalog, local } = state
  return (
    <div className="profile-access">
      {local && (
        <div className="profile-host">
          <strong>本机工具</strong>
          <p>
            {local.workspace
              ? '共享工作区 · ' + local.workspace
              : '每个 Agent 使用独立工作区，可读取和写入文件。'}
          </p>
          <p>{local.exec ? '本机终端可访问工作区之外的文件。' : '终端已关闭。'}</p>
          <p>{local.trust ? '已开启完全信任，本机操作无需确认。' : '敏感操作需要确认。'}</p>
        </div>
      )}
      {(['skills', 'mcp'] as const).map((kind) => {
        const label = kind === 'skills' ? 'Skills' : 'MCP'
        const items = catalog?.[kind] ?? []
        const selected = draft[kind] ?? []
        return (
          <fieldset className="profile-grants" key={kind}>
            <legend>{label}</legend>
            {items.length === 0 ? (
              <p className="muted small">暂无可用的 {label}</p>
            ) : (
              <>
                <p className="muted small">
                  {kind === 'skills'
                    ? '仅加载为这个 Agent 勾选的技能。'
                    : '每次调用 MCP 工具都需要你确认。'}
                </p>
                <div>
                  {items.map((item) => (
                    <label key={item.id}>
                      <input
                        type="checkbox"
                        checked={selected.includes(item.id)}
                        onChange={(event) => {
                          const ids = event.target.checked
                            ? [...selected, item.id]
                            : selected.filter((id) => id !== item.id)
                          update({ ...draft, [kind]: ids })
                        }}
                      />
                      <span>{item.name}</span>
                    </label>
                  ))}
                </div>
              </>
            )}
          </fieldset>
        )
      })}
    </div>
  )
}

export function PersonalSettings({ state, initial, agentId, onChange, onRemote }: Props) {
  const id = useId()
  const { model, agents } = state
  const [screen, setScreen] = useState<Screen>(() => {
    if (initial === 'model') return 'model'
    if (initial === 'new') return agents.length < limit ? createAgent() : 'agents'
    return agents.find((agent) => agent.id === agentId) ?? 'agents'
  })
  const [url, setUrl] = useState(model?.baseURL ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const current = screen === 'model' ? 'model' : 'agents'
  const [manual, setManual] = useState(false)
  const linked = state.agent === 'linked' && model
  const needsKey = !!linked || url.trim() !== model?.baseURL
  function open(next: Screen) {
    setError('')
    setScreen(next)
  }
  async function save(action: () => Promise<PersonalState>, select?: string) {
    if (saving.current) return
    saving.current = true
    setError('')
    setBusy(true)
    try {
      const updated = await action()
      if (select) onChange(updated, select)
      else onChange(updated)
    } catch {
      setError('保存失败，请检查设置和 Chat 服务后重试。')
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  function submitModel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const baseURL = url.trim()
    const name = String(data.get('model')).trim()
    const apiKey = String(data.get('apiKey')).trim()
    if (!validEndpoint(baseURL))
      return setError(
        '请填写有效的 Base URL。仅本机地址可使用 HTTP，请勿在地址中包含密钥或查询参数。',
      )
    if ((needsKey && !apiKey) || /[^!-~]/.test(apiKey))
      return setError('请填写有效的 API Key，密钥中不能包含空格。')
    if (!name) return setError('请填写模型名称。')
    void save(() => saveModel({ baseURL, model: name, ...(apiKey && { apiKey }) }))
  }
  function submitAgent(event: FormEvent<HTMLFormElement>, draft: AgentProfile) {
    event.preventDefault()
    const agent = {
      id: draft.id,
      name: draft.name.trim(),
      gender: draft.gender.trim(),
      persona: draft.persona.trim(),
      ...(draft.memory !== undefined && { memory: draft.memory.trim() }),
      ...(draft.autoMemory !== undefined && { autoMemory: draft.autoMemory }),
      ...(draft.modelMemory !== undefined && { modelMemory: draft.modelMemory }),
      ...(draft.skills && { skills: availableGrants(state.catalog, 'skills', draft.skills) }),
      ...(draft.mcp && { mcp: availableGrants(state.catalog, 'mcp', draft.mcp) }),
    }
    if (!agent.name || agent.name.length > 40)
      return setError('请填写 Agent 的名字，最多 40 个字符。')
    if (agent.gender.length > 20 || agent.persona.length > 2000)
      return setError('性别最多 20 个字符，角色设定最多 2000 个字符。')
    if ((agent.memory?.length ?? 0) > 4000) return setError('长期记忆最多 4000 个字符。')
    void save(() => saveAgent(editing ? 'update' : 'create', agent), agent.id)
  }
  const editing = typeof screen === 'object' ? agents.find((a) => a.id === screen.id) : undefined
  return (
    <fieldset className="personal-settings" disabled={busy} aria-busy={busy}>
      <div
        className="tabs"
        role="tablist"
        aria-label="设置分类"
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
          event.preventDefault()
          const next =
            event.currentTarget.querySelector<HTMLButtonElement>('[aria-selected="false"]')!
          next.focus()
          next.click()
        }}
      >
        {(['model', 'agents'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            className={current === tab ? 'tab active' : 'tab'}
            id={id + tab}
            aria-controls={id}
            aria-selected={current === tab}
            tabIndex={current === tab ? 0 : -1}
            onClick={() => open(tab)}
          >
            {tab === 'model' ? '模型配置' : 'Agent 管理'}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={id} aria-labelledby={id + current}>
        {screen === 'model' && linked && !manual ? (
          <section className="personal-form">
            <p className="personal-linked">
              <Link2 size={16} aria-hidden />
              正在使用本机 Friday Agent 的模型配置
            </p>
            <label className="field">
              Base URL
              <input type="url" value={linked.baseURL} readOnly data-testid="base-url" />
            </label>
            <label className="field">
              模型名称
              <input name="model" value={linked.model} readOnly data-testid="model-name" />
            </label>
            <p className="personal-note">
              <LockKeyhole size={14} aria-hidden />
              此处仅显示模型信息。手动配置只对 Chat 生效。
            </p>
            <Actions
              model
              busy={busy}
              error={error}
              onRemove={() => void save(resetModel)}
              onManual={() => {
                setError('')
                setManual(true)
              }}
            />
          </section>
        ) : screen === 'model' ? (
          <form className="personal-form" method="post" onSubmit={submitModel} noValidate>
            {linked ? (
              <div className="personal-choice">
                <p>为 Chat 单独设置模型时，请填写新的 API Key。</p>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    setError('')
                    setUrl(linked.baseURL)
                    setManual(false)
                  }}
                >
                  取消手动配置
                </button>
              </div>
            ) : (
              <p>支持 OpenAI 兼容接口。所有本机 Agent 共用此模型。</p>
            )}
            {state.agent === 'available' && (
              <div className="personal-choice">
                {model && <p>切换后将清除 Chat 单独保存的模型配置和密钥。</p>}
                <button className="btn" type="button" onClick={() => void save(inheritModel)}>
                  <Link2 size={15} aria-hidden />
                  使用本机 Friday Agent 配置
                </button>
              </div>
            )}
            <label className="field">
              Base URL
              <input
                value={url}
                type="url"
                maxLength={2048}
                required
                autoComplete="off"
                spellCheck={false}
                placeholder="https://api.openai.com/v1"
                data-testid="base-url"
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
            <label className="field">
              API Key
              {/* A new endpoint gets a fresh password input. Never send a key typed for another host. */}
              <input
                key={url}
                name="apiKey"
                maxLength={8192}
                type="password"
                required={needsKey}
                autoComplete="off"
                placeholder={needsKey ? '粘贴模型服务商提供的密钥' : '已保存，留空沿用原密钥'}
                data-testid="model-key"
              />
            </label>
            <label className="field">
              模型名称
              <input
                name="model"
                maxLength={256}
                defaultValue={model?.model}
                required
                spellCheck={false}
                placeholder="例如 gpt-4.1-mini"
                data-testid="model-name"
              />
            </label>
            <p className="personal-note">
              <LockKeyhole size={14} aria-hidden />
              密钥保存在 Chat 服务端的私有文件中，不会回显。
            </p>
            <Actions
              model
              busy={busy}
              error={error}
              onRemove={model ? () => void save(resetModel) : undefined}
            />
          </form>
        ) : screen === 'agents' ? (
          <AgentList agents={agents} open={open} />
        ) : (
          <form
            className="personal-form personal-editor"
            onSubmit={(event) => submitAgent(event, screen)}
            noValidate
          >
            <div className="personal-heading">
              <div className="personal-preview">
                <Avatar seed={agentSeed(screen.id)} size={44} />
                <strong>{editing ? '编辑 Agent' : '新建 Agent'}</strong>
              </div>
              <button type="button" className="btn ghost small" onClick={() => open('agents')}>
                <ArrowLeft size={14} aria-hidden />
                返回 Agent 列表
              </button>
            </div>
            <div className="personal-fields">
              <label className="field">
                名字
                <input
                  required
                  maxLength={40}
                  placeholder="例如 小满"
                  value={screen.name}
                  data-testid="agent-name"
                  onChange={(e) => setScreen({ ...screen, name: e.target.value })}
                />
              </label>
              <label className="field">
                性别
                <input
                  maxLength={20}
                  placeholder="选填"
                  value={screen.gender}
                  data-testid="agent-gender"
                  onChange={(e) => setScreen({ ...screen, gender: e.target.value })}
                />
              </label>
            </div>
            <label className="field">
              角色设定
              <textarea
                rows={3}
                maxLength={2000}
                placeholder="选填。例如，喜欢科幻小说的插画师，聊天时常用电影里的场景举例。"
                value={screen.persona}
                data-testid="agent-persona"
                onChange={(e) => setScreen({ ...screen, persona: e.target.value })}
              />
            </label>
            <div className="personal-counter muted small">{screen.persona.length} / 2000</div>
            <AutoMemory
              agent={editing?.id}
              enabled={screen.autoMemory ?? true}
              onToggle={(autoMemory) => setScreen({ ...screen, autoMemory })}
              assisted={screen.modelMemory ?? false}
              onAssist={(modelMemory) => setScreen({ ...screen, modelMemory })}
            />
            <label className="field">
              手动笔记（选填）
              <textarea
                rows={3}
                maxLength={4000}
                data-testid="agent-memory"
                autoComplete="off"
                placeholder="选填。例如，我偏好简短回答，每周六练习法语。"
                value={screen.memory ?? ''}
                onChange={(event) => setScreen({ ...screen, memory: event.target.value })}
              />
            </label>
            <div className="profile-note muted small">
              <span>仅供这个 Agent 使用，自动记忆不会覆盖你的笔记。请勿填写密钥。</span>
              <span>{screen.memory?.length ?? 0} / 4000</span>
            </div>
            <ProfileAccess state={state} draft={screen} update={setScreen} />

            <Actions
              busy={busy}
              error={error}
              agentName={editing?.name}
              onRemove={
                editing ? () => void save(() => deleteAgent(editing.id), editing.id) : undefined
              }
            />
          </form>
        )}
      </div>
      <div className="personal-remote">
        <button type="button" className="btn ghost small" onClick={onRemote}>
          <Link2 size={14} aria-hidden />
          连接远程 Agent
        </button>
      </div>
    </fieldset>
  )
}
