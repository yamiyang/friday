import { scene } from './muser/scene'
import { useId, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ChevronRight, Link2, LockKeyhole, Plus } from 'lucide-react'
import { Avatar } from './components/Avatar'
import {
  agentSeed,
  inheritModel,
  resetModel,
  saveAgent,
  saveModel,
  type AgentProfile,
  type PersonalState,
} from './personal'

type Props = {
  state: PersonalState
  initial: 'model' | 'agents' | 'new'
  agentId?: string
  onChange: (state: PersonalState, changedId?: string) => void
  onRemote: () => void
}
type Screen = 'model' | 'agents' | AgentProfile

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
  model?: boolean
  onManual?: () => void
  busy: boolean
  onRemove?: () => void
  error: string
}
function Actions({ model, busy, onManual, onRemove, error }: ActionsProps) {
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
          <p>仅断开 Chat 的模型连接并清除 Chat 单独保存的密钥。不会修改本机 Friday 的配置。 </p>
          <div className="row-end">
            <button type="button" className="btn" onClick={() => setConfirm(false)}>
              取消
            </button>
            <button type="button" className="btn danger" onClick={onRemove}>
              确认清除
            </button>
          </div>
        </div>
      ) : (
        <div className="personal-actions">
          {onRemove && (
            <button type="button" className="btn ghost danger" onClick={() => setConfirm(true)}>
              清除配置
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
        <span className="muted small">{agents.length} 个 Being</span>
        <button type="button" className="btn primary" onClick={() => open(createAgent())}>
          <Plus size={15} aria-hidden />
          新建 Being
        </button>
      </div>
      {agents.length === 0 ? (
        <div className="profile-host">
          <strong>还没有 Being</strong>
          <p>创建 Being 时只需填写名字。资料创建后只读。</p>
        </div>
      ) : (
        <>
          <p className="muted small">与本机 Friday Being 共用身份和记忆。</p>
          <ul>
            {agents.map((agent) => (
              <li key={agent.id}>
                <button
                  type="button"
                  className="personal-contact"
                  aria-label={'查看 ' + agent.name}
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

export function PersonalSettings(props: Props) {
  const id = useId()
  const saving = useRef(false)
  return <Settings {...props} id={id} saving={saving} />
}

function firstScreen({ initial, agentId, state }: Props): Screen {
  if (initial === 'model') return 'model'
  if (initial === 'new') return createAgent()
  return state.agents.find((agent) => agent.id === agentId) ?? 'agents'
}

type SettingsState = { screen: Screen; url: string; manual: boolean; error: string; busy: boolean }
const Settings = scene<Props & { id: string; saving: { current: boolean } }, SettingsState>(
  (props) => ({
    screen: firstScreen(props),
    url: props.state.model?.baseURL ?? '',
    manual: false,
    error: '',
    busy: false,
  }),
  ({ state, id, saving, onChange, onRemote }, { screen, url, manual, error, busy }, patch) => {
    const { model, agents } = state
    const current = screen === 'model' ? 'model' : 'agents'
    const setError = (error: string) => patch({ error })
    const linked = state.agent === 'linked' && model
    const needsKey = !!linked || url.trim() !== model?.baseURL
    function open(next: Screen) {
      patch({ error: '', screen: next })
    }
    async function save(action: () => Promise<PersonalState>, select?: string) {
      if (saving.current) return
      saving.current = true
      patch({ error: '', busy: true })
      try {
        const updated = await action()
        if (select) onChange(updated, select)
        else onChange(updated)
      } catch {
        setError('保存失败，请检查设置和 Chat 服务后重试。')
      } finally {
        saving.current = false
        patch({ busy: false })
      }
    }
    function submitModel(event: FormEvent<HTMLFormElement>) {
      event.preventDefault()
      const target = event.currentTarget
      const data =
        target instanceof HTMLFormElement
          ? new FormData(target)
          : (target as unknown as { formData(): FormData }).formData()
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
      }
      if (!agent.name || agent.name.length > 40)
        return setError('请填写 Being 的名字，最多 40 个字符。')
      if (agent.gender.length > 20 || agent.persona.length > 2000)
        return setError('性别最多 20 个字符，角色设定最多 2000 个字符。')
      if (agents.some((a) => a.name === agent.name))
        return setError('同名 Being 已存在，请从列表打开。')
      void save(() => saveAgent('create', agent), agent.id)
    }
    const editing = typeof screen === 'object' ? agents.find((a) => a.id === screen.id) : undefined
    return (
      <fieldset
        data-muser="settings"
        className="personal-settings"
        disabled={busy}
        aria-busy={busy}
      >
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
              {tab === 'model' ? '模型配置' : 'Being 管理'}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={id} aria-labelledby={id + current}>
          {screen === 'model' && linked && !manual ? (
            <section className="personal-form">
              <p className="personal-linked">
                <Link2 size={16} aria-hidden />
                正在使用本机 Friday 的模型配置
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
                  patch({ error: '', manual: true })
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
                      patch({ error: '', url: linked.baseURL, manual: false })
                    }}
                  >
                    取消手动配置
                  </button>
                </div>
              ) : (
                <p>支持 OpenAI 兼容接口。所有本机 Being 共用此模型。</p>
              )}
              {state.agent === 'available' && (
                <div className="personal-choice">
                  {model && <p>切换后将清除 Chat 单独保存的模型配置和密钥。</p>}
                  <button className="btn" type="button" onClick={() => void save(inheritModel)}>
                    <Link2 size={15} aria-hidden />
                    使用本机 Friday 配置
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
                  onChange={(e) => patch({ url: e.target.value })}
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
                  <strong>{editing ? 'Being 资料' : '新建 Being'}</strong>
                </div>
                <button type="button" className="btn ghost small" onClick={() => open('agents')}>
                  <ArrowLeft size={14} aria-hidden />
                  返回 Being 列表
                </button>
              </div>
              <div className="personal-fields">
                <label className="field">
                  名字
                  <input
                    required
                    maxLength={40}
                    placeholder="例如 小满"
                    readOnly={!!editing}
                    value={screen.name}
                    data-testid="agent-name"
                    onChange={(e) => patch({ screen: { ...screen, name: e.target.value } })}
                  />
                </label>
                <label className="field">
                  性别
                  <input
                    maxLength={20}
                    placeholder="选填"
                    readOnly={!!editing}
                    value={screen.gender}
                    data-testid="agent-gender"
                    onChange={(e) => patch({ screen: { ...screen, gender: e.target.value } })}
                  />
                </label>
              </div>
              <label className="field">
                角色设定
                <textarea
                  rows={3}
                  maxLength={2000}
                  placeholder="选填。例如，喜欢科幻小说的插画师，聊天时常用电影里的场景举例。"
                  readOnly={!!editing}
                  value={screen.persona}
                  data-testid="agent-persona"
                  onChange={(e) => patch({ screen: { ...screen, persona: e.target.value } })}
                />
              </label>
              <div className="personal-counter muted small">{screen.persona.length} / 2000</div>
              {editing ? (
                <p className="muted small">
                  资料与终端中的同名 Being 共用。可在「Being 状态」查看记忆。
                </p>
              ) : (
                <Actions busy={busy} error={error} />
              )}
            </form>
          )}
        </div>
        <div className="personal-remote">
          <button type="button" className="btn ghost small" onClick={onRemote}>
            <Link2 size={14} aria-hidden />
            连接远程 Being
          </button>
        </div>
      </fieldset>
    )
  },
)
