import { Column, component, Row, Textarea } from '@kinyo/ui'
import { ChevronRight, Link2 } from 'lucide'
import { Alert, Avatar, Button, Card, Field, Icon, Line, TabBar, Tap, Txt } from './components/ui'
import { PlanSettings } from './PlanSettings'
import { BodyPanel } from './BodySettings'
import type { SettingsTab } from './model'
import {
  agentSeed,
  inheritModel,
  resetModel,
  saveAgent,
  saveModel,
  type AgentProfile,
  type PersonalState,
} from './personal'
import { palette, themeOf } from './theme'

type Props = SettingsTab & {
  state: PersonalState
  onChange: (state: PersonalState, changedId?: string) => void
  onRemote: () => void
}
type Screen = 'model' | 'agents' | AgentProfile
type Save = (action: () => Promise<PersonalState>, select?: string) => void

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

const Note = ({ children }: { children: string }) => (
  <Txt muted fontSize={12}>
    {children}
  </Txt>
)

const Remove = component<{ disabled: boolean; onRemove: () => void }>(({ signal }) => {
  const confirm = signal(false)
  const ask = (value: boolean) => () => {
    confirm.value = value
  }
  return ({ disabled, onRemove }) =>
    confirm.value ? (
      <Card>
        <Txt fontSize={13}>
          仅断开 Chat 的模型连接并清除 Chat 单独保存的密钥。不会修改本机 Friday 的配置。
        </Txt>
        <Row className="gap-2 justify-end">
          <Button small onClick={ask(false)}>
            取消
          </Button>
          <Button small tone="danger" disabled={disabled} onClick={onRemove}>
            确认清除
          </Button>
        </Row>
      </Card>
    ) : (
      <Button tone="danger" disabled={disabled} onClick={ask(true)}>
        清除配置
      </Button>
    )
})

const ModelSettings = component<{
  state: PersonalState
  busy: boolean
  save: Save
  fail: (text: string) => void
}>(({ signal }) => {
  // Undefined means untouched, so the saved value stays visible.
  const url = signal<string | undefined>(undefined)
  const name = signal<string | undefined>(undefined)
  const key = signal('')
  const manual = signal(false)
  function setUrl(value: string) {
    // Never send a key typed for another host.
    key.value = ''
    url.value = value
  }
  function setName(value: string) {
    name.value = value
  }
  return ({ state, busy, save, fail }) => {
    const { model } = state
    const linked = state.agent === 'linked' && model
    if (linked && !manual.value)
      return (
        <Column className="gap-3">
          <Row className="gap-2 items-center">
            <Icon icon={Link2} color={palette.value.ok} />
            <Txt flex={1} fontWeight={500} color={palette.value.ok}>
              正在使用本机 Friday 的模型配置
            </Txt>
          </Row>
          <Field label="Base URL" value={linked.baseURL} readOnly onChange={setUrl} />
          <Field label="模型名称" value={linked.model} readOnly onChange={setName} />
          <Note>此处仅显示模型信息。手动配置只对 Chat 生效。</Note>
          <Button
            tone="primary"
            disabled={busy}
            onClick={() => {
              fail('')
              manual.value = true
            }}
          >
            手动配置
          </Button>
          <Remove disabled={busy} onRemove={() => save(resetModel)} />
        </Column>
      )
    const address = url.value ?? model?.baseURL ?? ''
    const modelName = name.value ?? model?.model ?? ''
    const needsKey = !!linked || address.trim() !== model?.baseURL
    function submit() {
      const baseURL = address.trim()
      const apiKey = key.value.trim()
      if (!validEndpoint(baseURL))
        return fail(
          '请填写有效的 Base URL。仅本机地址可使用 HTTP，请勿在地址中包含密钥或查询参数。',
        )
      if ((needsKey && !apiKey) || /[^!-~]/.test(apiKey))
        return fail('请填写有效的 API Key，密钥中不能包含空格。')
      if (!modelName.trim()) return fail('请填写模型名称。')
      save(() => saveModel({ baseURL, model: modelName.trim(), ...(apiKey && { apiKey }) }))
    }
    return (
      <Column className="gap-3">
        {linked ? (
          <Card>
            <Txt fontSize={13}>为 Chat 单独设置模型时，请填写新的 API Key。</Txt>
            <Button
              small
              disabled={busy}
              onClick={() => {
                fail('')
                url.value = undefined
                name.value = undefined
                key.value = ''
                manual.value = false
              }}
            >
              取消手动配置
            </Button>
          </Card>
        ) : (
          <Txt>支持 OpenAI 兼容接口。所有本机 Being 共用此模型。</Txt>
        )}
        {state.agent === 'available' && (
          <Card>
            {model && <Txt fontSize={13}>切换后将清除 Chat 单独保存的模型配置和密钥。</Txt>}
            <Button small disabled={busy} onClick={() => save(inheritModel)}>
              使用本机 Friday 配置
            </Button>
          </Card>
        )}
        <Field
          label="Base URL"
          testId="base-url"
          placeholder="https://api.openai.com/v1"
          maxLength={2048}
          disabled={busy}
          value={address}
          onChange={setUrl}
          onSubmit={submit}
        />
        <Field
          label="API Key"
          testId="model-key"
          placeholder={needsKey ? '粘贴模型服务商提供的密钥' : '已保存，留空沿用原密钥'}
          password
          maxLength={8192}
          disabled={busy}
          value={key.value}
          onChange={(value) => {
            key.value = value
          }}
          onSubmit={submit}
        />
        <Field
          label="模型名称"
          testId="model-name"
          placeholder="例如 gpt-4.1-mini"
          maxLength={256}
          disabled={busy}
          value={modelName}
          onChange={setName}
          onSubmit={submit}
        />
        <Note>密钥保存在 Chat 服务端的私有文件中，不会回显。</Note>
        <Button tone="primary" testId="save-model" disabled={busy} onClick={submit}>
          {busy ? '保存中…' : '保存并启用'}
        </Button>
        {model && <Remove disabled={busy} onRemove={() => save(resetModel)} />}
      </Column>
    )
  }
})

function AgentList({
  agents,
  open,
}: {
  agents: AgentProfile[]
  open: (agent: AgentProfile) => void
}) {
  return (
    <Column className="gap-2.5">
      <Row className="items-center justify-between">
        <Note>{agents.length + ' 个 Being'}</Note>
        <Button small tone="primary" onClick={() => open(createAgent())}>
          新建 Being
        </Button>
      </Row>
      {agents.length === 0 ? (
        <Card>
          <Txt fontWeight={600}>还没有 Being</Txt>
          <Txt fontSize={13}>创建 Being 时只需填写名字。资料创建后只读。</Txt>
        </Card>
      ) : (
        <Note>与本机 Friday Being 共用身份和记忆。</Note>
      )}
      {agents.map((agent) => (
        <Tap key={agent.id} label={'查看 ' + agent.name} onClick={() => open(agent)}>
          <Row className="p-2 gap-2.5 items-center">
            <Avatar seed={agentSeed(agent.id)} size={36} />
            <Column className="flex-1">
              <Line weight={600}>{agent.name}</Line>
              <Line size={12} color={palette.value.muted}>
                {agent.persona || '未填写角色设定'}
              </Line>
            </Column>
            <Icon icon={ChevronRight} />
          </Row>
        </Tap>
      ))}
    </Column>
  )
}

function AgentEditor({
  draft,
  saved,
  busy,
  back,
  edit,
  submit,
  settings,
  planChanged,
}: {
  key?: string
  draft: AgentProfile
  saved: boolean
  busy: boolean
  back: () => void
  edit: (draft: AgentProfile) => void
  submit: () => void
  settings: PersonalState
  planChanged: (state: PersonalState) => void
}) {
  return (
    <Column className="gap-3">
      <Row className="gap-2.5 items-center">
        <Avatar seed={agentSeed(draft.id)} size={44} />
        <Txt flex={1} fontWeight={600}>
          {saved ? 'Being 资料' : '新建 Being'}
        </Txt>
        <Button small tone="ghost" disabled={busy} onClick={back}>
          返回 Being 列表
        </Button>
      </Row>
      <Field
        label="名字"
        placeholder="例如 小满"
        maxLength={40}
        readOnly={saved}
        disabled={busy}
        value={draft.name}
        onChange={(name) => edit({ ...draft, name })}
      />
      <Field
        label="性别"
        placeholder="选填"
        maxLength={20}
        readOnly={saved}
        disabled={busy}
        value={draft.gender}
        onChange={(gender) => edit({ ...draft, gender })}
      />
      <Column className="gap-[5px]">
        <Txt fontSize={13} semantics={{ private: true }}>
          角色设定
        </Txt>
        <Textarea
          label="角色设定"
          placeholder="选填。例如，喜欢科幻小说的插画师，聊天时常用电影里的场景举例。"
          theme={themeOf('field')}
          height={104}
          maxLength={2000}
          readOnly={saved}
          disabled={busy}
          value={draft.persona}
          onChange={(persona) => edit({ ...draft, persona })}
        />
        <Txt muted fontSize={11} alignSelf="end">
          {draft.persona.length} / 2000
        </Txt>
      </Column>
      {saved ? (
        <Note>资料与终端中的同名 Being 共用。可在会话的「主页」查看记忆。</Note>
      ) : (
        <Button tone="primary" testId="save-agent" disabled={busy} onClick={submit}>
          {busy ? '保存中…' : '保存并聊天'}
        </Button>
      )}
      {saved && <BodyPanel key="bodies" agent={draft} />}
      {saved && (
        <PlanSettings
          key="plans"
          agent={draft}
          selected={settings.plans?.[draft.id]}
          update={planChanged}
        />
      )}
    </Column>
  )
}

/** Remount with a new key to open another section. */
export const PersonalSettings = component<Props>(({ signal }) => {
  const chosen = signal<Screen | undefined>(undefined)
  const error = signal('')
  const busy = signal(false)
  const blank = createAgent()

  return ({ state, initial, agentId, onChange, onRemote }) => {
    const { agents } = state
    const screen: Screen =
      chosen.value ??
      (initial === 'model'
        ? 'model'
        : initial === 'new'
          ? blank
          : (agents.find((agent) => agent.id === agentId) ?? 'agents'))
    const fail = (text: string) => {
      error.value = text
    }
    function open(next: Screen) {
      fail('')
      chosen.value = next
    }
    const save: Save = (action, select) => {
      fail('')
      busy.value = true
      void action()
        .then((updated) => (select ? onChange(updated, select) : onChange(updated)))
        .catch(() => fail('保存失败，请检查设置和 Chat 服务后重试。'))
        .finally(() => {
          busy.value = false
        })
    }
    function submitAgent(draft: AgentProfile) {
      const agent = {
        id: draft.id,
        name: draft.name.trim(),
        gender: draft.gender.trim(),
        persona: draft.persona.trim(),
      }
      if (!agent.name || agent.name.length > 40)
        return fail('请填写 Being 的名字，最多 40 个字符。')
      if (agent.gender.length > 20 || agent.persona.length > 2000)
        return fail('性别最多 20 个字符，角色设定最多 2000 个字符。')
      if (agents.some((a) => a.name === agent.name))
        return fail('同名 Being 已存在，请从列表打开。')
      save(() => saveAgent('create', agent), agent.id)
    }
    return (
      <Column className="gap-3.5">
        <TabBar
          options={[
            { value: 'model', label: '模型配置' },
            { value: 'agents', label: 'Being 管理' },
          ]}
          value={screen === 'model' ? 'model' : 'agents'}
          disabled={busy.value}
          onChange={open}
        />
        {screen === 'model' ? (
          <ModelSettings key="model" state={state} busy={busy.value} save={save} fail={fail} />
        ) : screen === 'agents' ? (
          <AgentList agents={agents} open={open} />
        ) : (
          <AgentEditor
            key={screen.id}
            draft={screen}
            saved={agents.some((a) => a.id === screen.id)}
            busy={busy.value}
            back={() => open('agents')}
            edit={(draft) => {
              chosen.value = draft
            }}
            submit={() => submitAgent(screen)}
            settings={state}
            planChanged={onChange}
          />
        )}
        {error.value && <Alert key="alert" text={error.value} />}
        <Button key="remote" small tone="ghost" disabled={busy.value} onClick={onRemote}>
          连接远程 Being
        </Button>
      </Column>
    )
  }
})
