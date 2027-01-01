import { Column, component, Row } from '@kinyo/ui'
import {
  Cloud,
  Container,
  LockKeyhole,
  Monitor,
  Server,
  TriangleAlert,
  type IconNode,
} from 'lucide'
import {
  Alert,
  Button,
  Choice,
  Disclosure,
  Heading,
  Icon,
  Picker,
  Rule,
  Txt,
} from './components/ui'
import {
  loadBodies,
  transferBody,
  type AgentProfile,
  type BodyMode,
  type BodySettings,
} from './personal'
import { palette } from './theme'

const modes: { id: BodyMode; title: string; text: string }[] = [
  { id: 'none', title: '不授权', text: '不能使用这个 Body。' },
  { id: 'shared', title: '共享', text: '常规读写和查看命令自动执行，敏感操作需要你确认。' },
  { id: 'private', title: '完全授权', text: '所有文件修改和终端命令都自动执行，不再询问。' },
  { id: 'borrowed', title: '租借', text: '每次操作都需要你确认，到期后自动收回。' },
]
const leases = [
  { value: '1', label: '1 小时' },
  { value: '8', label: '8 小时' },
  { value: '24', label: '1 天' },
  { value: '168', label: '7 天' },
  { value: '720', label: '30 天' },
]
const kinds: Record<BodySettings['type'], { label: string; icon: IconNode; missing: string }> = {
  local: { label: '本机', icon: Monitor, missing: '' },
  docker: {
    label: 'Docker 容器',
    icon: Container,
    missing: '这台电脑没有安装 Docker。权限可以先保存，安装后生效。',
  },
  ssh: {
    label: 'SSH 主机',
    icon: Server,
    missing: '这台电脑没有可用的 SSH 客户端。权限可以先保存，安装后生效。',
  },
  remote: {
    label: '远程 Worker',
    icon: Cloud,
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

const Note = ({ children }: { children: string }) => (
  <Txt muted fontSize={12}>
    {children}
  </Txt>
)
function Warning({ children, icon }: { children: string; icon?: IconNode }) {
  const color = palette.value.err
  return (
    <Row className="gap-1.5">
      {icon && <Icon icon={icon} size={18} color={color} />}
      <Txt flex={1} fontSize={13} color={color}>
        {children}
      </Txt>
    </Row>
  )
}

const BodyItem = component<{
  agent: AgentProfile
  body: BodySettings
  enabled: boolean
  onChange: (bodies: BodySettings[]) => void
}>(({ signal }) => {
  // Undefined means untouched, so the saved mode stays selected.
  const chosen = signal<BodyMode | undefined>(undefined)
  const hours = signal('8')
  const status = signal<'idle' | 'busy' | 'saved' | 'failed'>('idle')

  return ({ agent, body, enabled, onChange }) => {
    const c = palette.value
    const { label, icon, missing } = kinds[body.type]
    const local = body.type === 'local'
    const place = body.root ?? body.target
    const mode = chosen.value ?? body.policy?.relationship ?? 'none'
    const busy = status.value === 'busy'
    async function submit() {
      status.value = 'busy'
      try {
        const lease = mode === 'borrowed' ? Number(hours.value) : undefined
        onChange(await transferBody(agent.id, body.name, mode, lease))
        status.value = 'saved'
      } catch {
        status.value = 'failed'
      }
    }
    return (
      <Column className="p-[1px] rounded-[10px]" backgroundColor={c.line}>
        <Column className="p-1.5 rounded-[9px]" backgroundColor={c.surface}>
          <Disclosure
            title={body.name}
            detail={place ? label + ' · ' + place : label}
            icon={icon}
            status={summary(body)}
            statusColor={body.active ? c.ok : c.muted}
          >
            <Column className="p-1.5 gap-2.5">
              {!body.policy && (
                <Warning>无法读取已保存的权限，这个 Body 已关闭。请重新选择。</Warning>
              )}
              {enabled && !body.available && <Note>{missing}</Note>}
              {!body.terminal && (
                <Note>
                  {local
                    ? '终端已在启动时停用，只能使用文件工具。'
                    : '终端默认关闭，只能使用文件工具。启动 Chat 前设置 FRIDAY_BODY_EXEC=1 可开启。'}
                </Note>
              )}
              {!local && <Note>这里的文件是临时的，重启后可能清空。</Note>}
              <Txt key="legend" fontSize={13} fontWeight={500}>
                {agent.name} 可以怎样使用 {body.name}
              </Txt>
              <Column key="modes" className="gap-0.5">
                {modes.map(({ id, title, text }) => (
                  <Choice
                    key={id}
                    label={title}
                    hint={text}
                    round
                    disabled={busy}
                    value={mode === id}
                    onChange={() => {
                      chosen.value = id
                      status.value = 'idle'
                    }}
                  />
                ))}
              </Column>
              {mode === 'borrowed' && (
                <Picker
                  key="lease"
                  label="租期（从保存时算起）"
                  options={leases}
                  disabled={busy}
                  value={hours.value}
                  onChange={(value) => {
                    hours.value = value
                    status.value = 'idle'
                  }}
                />
              )}
              {mode === 'private' && local && (
                <Warning key="account" icon={TriangleAlert}>
                  终端命令以你的账户权限运行，可以访问工作目录之外的文件。
                </Warning>
              )}
              {status.value === 'failed' && (
                <Alert key="failed" text="保存失败，权限没有改变。请检查 Chat 服务后重试。" />
              )}
              <Row key="save" className="gap-3 items-center justify-end">
                {status.value === 'saved' && <Alert key="saved" text="已保存" color={c.ok} />}
                <Button key="submit" tone="primary" disabled={busy} onClick={() => void submit()}>
                  {busy ? '保存中…' : '保存权限'}
                </Button>
              </Row>
            </Column>
          </Disclosure>
        </Column>
      </Column>
    )
  }
})

// Being names are unique on this computer, so each one carries its own transfers.
export const BodyPanel = component<{ agent: AgentProfile }>(({ signal, onMount }) => {
  const bodies = signal<BodySettings[] | undefined>(undefined)
  const failed = signal(false)
  let id = ''
  async function load() {
    failed.value = false
    try {
      bodies.value = await loadBodies(id)
    } catch {
      failed.value = true
    }
  }
  onMount(() => void load())

  return ({ agent }) => {
    id = agent.id
    const list = bodies.value
    // This computer needs no setup, so it is only unavailable when the host disabled every Body.
    const enabled = !list?.some((body) => body.type === 'local' && !body.available)
    return (
      <Column className="gap-2.5">
        <Rule />
        <Heading>Body 权限</Heading>
        {failed.value ? (
          <Row key="failed" className="gap-2.5 items-center">
            <Column className="flex-1">
              <Alert text="无法读取 Body 列表，请检查 Chat 服务后重试。" />
            </Column>
            <Button small onClick={() => void load()}>
              重试
            </Button>
          </Row>
        ) : !list ? (
          <Txt key="loading" muted>
            正在读取 Body 列表…
          </Txt>
        ) : (
          <Column key="list" className="gap-2">
            <Note>{`${agent.name} 可以同时使用多个 Body，每个 Body 的权限单独设置。`}</Note>
            {!enabled && <Warning>本次启动已停用所有 Body。保存的权限会在重新启用后生效。</Warning>}
            {list.map((body) => (
              <BodyItem
                key={body.name}
                agent={agent}
                body={body}
                enabled={enabled}
                onChange={(next) => {
                  bodies.value = next
                }}
              />
            ))}
            <Note key="add">在终端运行 friday body add 可以添加更多 Body。</Note>
            <Row key="scope" className="gap-1.5">
              <Icon icon={LockKeyhole} size={18} />
              <Txt flex={1} muted fontSize={12}>
                只对 {agent.name} 生效，终端中的同名 Being
                也使用这些权限。从下一条消息开始生效，并重新开始对话上下文，长期记忆不变。
              </Txt>
            </Row>
          </Column>
        )}
      </Column>
    )
  }
})
