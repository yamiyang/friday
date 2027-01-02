import { Column, component, Row, Textarea } from '@kinyo/ui'
import { ChevronRight } from 'lucide'
import { Alert, Avatar, Button, Card, Field, Icon, Line, TabBar, Tap, Txt } from './components/ui'
import { BodyPanel } from './BodySettings'
import type { SettingsTab } from './model'
import { agentSeed, DeleteBeingError, deleteBeing, loadPersonal, saveAgent, type AgentProfile, type PersonalState } from './personal'
import { settingsPlugins } from './settings/plugins'
import { palette, themeOf } from './theme'

type Props = SettingsTab & {
  state: PersonalState
  onChange: (state: PersonalState, changedId?: string) => void
  onRemote: () => void
}
type Screen = 'agents' | AgentProfile | { plugin: string }
type Save = (action: () => Promise<PersonalState>, select: string) => void

const createAgent = (): AgentProfile => ({
  id: crypto.randomUUID(),
  name: '',
  gender: '',
  persona: '',
})

const Note = ({ children }: { children: string }) => (
  <Txt muted fontSize="xs">
    {children}
  </Txt>
)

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
          <Txt fontSize="sm">创建 Being 时只需填写名字。资料创建后只读。</Txt>
        </Card>
      ) : (
        <Note>与本机 Friday Being 共用身份和记忆。</Note>
      )}
      {agents.map((agent) => (
        <Tap key={agent.id} label={'查看 ' + agent.name} onClick={() => open(agent)}>
          <Row className="p-2 gap-2.5 items-center">
            <Avatar seed={agentSeed(agent.id)} size={36} shape="square" />
            <Column className="flex-1">
              <Line weight={600}>{agent.name}</Line>
              <Line size="xs" color={palette.value.muted}>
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
  onChange,
  remove,
}: {
  key?: string
  draft: AgentProfile
  saved: boolean
  busy: boolean
  back: () => void
  edit: (draft: AgentProfile) => void
  submit: () => void
  onChange: (state: PersonalState) => void
  remove?: {
    confirming: boolean
    busy: boolean
    error: string
    disabled: boolean
    start: () => void
    cancel: () => void
    confirm: () => void
  }
}) {
  return (
    <Column className="gap-3">
      <Row className="gap-2.5 items-center">
        <Avatar seed={agentSeed(draft.id)} size={44} shape="square" />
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
        <Txt fontSize="sm" semantics={{ private: true }}>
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
        <Txt muted fontSize="xs" alignSelf="end">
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
      {saved &&
        settingsPlugins.map((plugin) =>
          plugin.agent ? (
            <Column key={'plugin:' + plugin.id} className="gap-3">
              {plugin.agent({ agent: draft, onChange })}
            </Column>
          ) : null,
        )}
      {saved && remove && (
        <Column key="delete" className="gap-2">
          {!remove.confirming ? (
            <Button tone="danger" disabled={remove.busy || remove.disabled} onClick={remove.start}>
              删除 Being
            </Button>
          ) : (
            <>
              <Alert
                key="delete-warning"
                text={`确定永久删除「${draft.name}」？此操作不可恢复。将清理它的 Chat 对话、历史、看板、联系人记录、群成员身份、组织成员关系，以及 Being 的身份、会话、备忘、记忆和运行数据；群聊和其他 Being 不受影响。`}
              />
              {remove.error && <Alert key="delete-error" text={remove.error} />}
              <Row key="delete-actions" className="gap-2 justify-end">
                <Button disabled={remove.busy} onClick={remove.cancel}>
                  取消
                </Button>
                <Button tone="danger" disabled={remove.busy} onClick={remove.confirm}>
                  {remove.busy ? '删除中…' : '确认删除'}
                </Button>
              </Row>
            </>
          )}
          {remove.disabled && <Note>至少保留一个 Being，不能删除最后一个。</Note>}
        </Column>
      )}
    </Column>
  )
}

/** Remount with a new key to open another section. */
export const PersonalSettings = component<Props>(({ signal }) => {
  const chosen = signal<Screen | undefined>(undefined)
  const error = signal('')
  const busy = signal(false)
  const confirmingDelete = signal(false)
  const deleteError = signal('')
  const deleting = signal(false)
  const blank = createAgent()

  return ({ state, initial, agentId, onChange, onRemote }) => {
    const { agents } = state
    const plugin = settingsPlugins.find((item) => item.id === initial && item.screen)
    const screen: Screen =
      chosen.value ??
      (initial === 'new'
        ? blank
        : plugin
          ? { plugin: plugin.id }
          : (agents.find((agent) => agent.id === agentId) ?? 'agents'))
    const fail = (text: string) => {
      error.value = text
    }
    function open(next: Screen) {
      fail('')
      confirmingDelete.value = false
      deleteError.value = ''
      chosen.value = next
    }
    const save: Save = (action, select) => {
      fail('')
      busy.value = true
      void action()
        .then((updated) => onChange(updated, select))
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
    function removeAgent(agent: AgentProfile) {
      deleteError.value = ''
      deleting.value = true
      void deleteBeing(agent.id)
        .then(() => loadPersonal())
        .then((updated) => {
          confirmingDelete.value = false
          chosen.value = undefined
          onChange(updated, agent.id)
        })
        .catch((reason) => {
          const code = reason instanceof DeleteBeingError ? reason.code : 'DELETE_FAILED'
          deleteError.value =
            code === 'LAST_BEING'
              ? '至少保留一个 Being，无法删除最后一个。'
              : code === 'FORBIDDEN'
                ? '只有已配对的 owner 可以删除 Being。'
                : code === 'NOT_FOUND'
                  ? 'Being 不存在或已被删除。'
                  : code === 'CLEANUP_FAILED'
                    ? 'Being 已删除，但 Chat 清理失败，请重试。'
                    : code === 'BEING_DELETE_FAILED'
                      ? 'Being 数据删除失败，未做 Chat 清理，请稍后重试。'
                      : code === 'BEING_DELETE_UNAVAILABLE'
                        ? '当前 Being 不支持删除，请更新后重试。'
                        : '删除失败，请稍后重试。'
        })
        .finally(() => {
          deleting.value = false
        })
    }
    const pluginId = typeof screen === 'object' && 'plugin' in screen ? screen.plugin : undefined
    const active = pluginId ? 'plugin:' + pluginId : 'agents'
    const current = pluginId ? settingsPlugins.find((item) => item.id === pluginId) : undefined
    return (
      <Column className="gap-3.5">
        <TabBar
          options={[
            { value: 'agents', label: 'Being 管理' },
            ...settingsPlugins
              .filter((item) => item.screen)
              .map((item) => ({ value: 'plugin:' + item.id, label: item.label })),
          ]}
          value={active}
          disabled={busy.value}
          onChange={(value) =>
            open(value === 'agents' ? 'agents' : { plugin: value.slice('plugin:'.length) })
          }
        />
        {screen === 'agents' ? (
          <AgentList agents={agents} open={open} />
        ) : 'plugin' in screen ? (
          <Column key={'plugin:' + screen.plugin} className="gap-3">
            {current!.screen!({ onChange: (next) => onChange(next) })}
          </Column>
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
            onChange={(next) => onChange(next)}
            remove={{
              confirming: confirmingDelete.value,
              busy: deleting.value,
              error: deleteError.value,
              disabled: agents.length <= 1,
              start: () => {
                deleteError.value = ''
                confirmingDelete.value = true
              },
              cancel: () => {
                confirmingDelete.value = false
                deleteError.value = ''
              },
              confirm: () => removeAgent(screen),
            }}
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
