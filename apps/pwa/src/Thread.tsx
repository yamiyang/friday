import { Column, mot, Row, ScrollView, signal } from 'motmot'
import { Spinner } from 'motmot-ui'
import { Control } from 'motmot'
import { CircleAlert, ShieldAlert, Sparkles, Terminal } from 'lucide'
import { agentErrorCode } from './agent'
import { Markdown } from './components/Markdown'
import { Alert, Button, Card, CopyButton, Disclosure, Icon, Txt } from './components/ui'
import { recall, type Memory } from './lib/memory'
import type { OptionsReplyHandler } from './lib/options'
import { palette, themeOf } from './theme'
import type { Tool, Turn } from './timeline'

type Vote = (id: string, allow: boolean) => Promise<void>

/** Long output scrolls in its own box. One bubble around all of it would exceed the largest canvas. */
const LONG = 200
const CHUNK = 100
function Output({ text }: { text: string }) {
  const lines = text.split('\n')
  if (lines.length <= LONG)
    return (
      <Txt mono selectable fontSize={12} semantics={{ role: 'code' }}>
        {text}
      </Txt>
    )
  return (
    <ScrollView height={480} semantics={{ name: '完整输出' }}>
      {Array.from({ length: Math.ceil(lines.length / CHUNK) }, (_, i) => (
        <Txt key={i} mono selectable fontSize={12} semantics={{ role: 'code' }}>
          {lines.slice(i * CHUNK, (i + 1) * CHUNK).join('\n')}
        </Txt>
      ))}
    </ScrollView>
  )
}

/** A component of its own, so a closed card never builds or lays out its output. */
const ToolDetail = mot<{ tool: Tool; feeling: boolean }>(() => ({ tool, feeling }) => (
  <Column gap={6} padding={6} paddingTop={0}>
    {!feeling && (
      <>
        <Txt muted fontSize={12}>
          调用参数
        </Txt>
        <Output text={JSON.stringify(tool.args, null, 2)} />
      </>
    )}
    {tool.status === 'done' && (
      <>
        <Row alignItems="center" justifyContent="space-between">
          <Txt muted fontSize={12}>
            执行结果
          </Txt>
          <CopyButton value={tool.result!} />
        </Row>
        <Output text={tool.result || '（无输出）'} />
      </>
    )}
  </Column>
))

const undecided = () => ({ choice: signal<boolean | undefined>(undefined), failed: signal('') })

const ToolCard = mot<{ tool: Tool; active: boolean; vote: Vote; memory: Memory }>(() => {
  return ({ tool, active, vote, memory }) => {
    const { choice, failed } = recall(memory, 'vote', undecided)
    const c = palette.value
    const waiting = tool.status === 'approval' && active
    const done = tool.status === 'done'
    const feeling = tool.name === 'introspect' && !waiting && Object.keys(tool.args).length === 0
    const status = done
      ? tool.failed
        ? '调用失败'
        : '已完成'
      : !active
        ? '已结束'
        : !waiting
          ? '执行中'
          : choice.value === undefined
            ? '需要授权'
            : choice.value
              ? '已允许'
              : '已拒绝'
    async function submit(allow: boolean) {
      failed.value = ''
      choice.value = allow
      try {
        await vote(tool.id, allow)
      } catch (error) {
        failed.value = errors.get(agentErrorCode(error)) ?? '授权失败，请重试'
        choice.value = undefined
      }
    }
    return (
      <Card color={waiting ? c.warn : c.line} padding={6}>
        <Disclosure
          open={waiting}
          title={feeling ? '内省' : tool.name}
          icon={waiting ? ShieldAlert : feeling ? Sparkles : Terminal}
          status={status}
          statusColor={tool.failed ? c.err : done ? c.ok : c.muted}
          memory={memory}
        >
          <ToolDetail tool={tool} feeling={feeling} />
        </Disclosure>
        {waiting && choice.value === undefined && (
          <Column gap={8} padding={6} paddingTop={0}>
            {tool.name === 'sandbox.exec' && (
              <Txt fontSize={12} color={c.warn}>
                本机终端，命令可访问工作区之外的文件
              </Txt>
            )}
            {failed.value && <Alert key="alert" text={failed.value} />}
            <Row key="vote" gap={8} justifyContent="end">
              <Button small onClick={() => void submit(false)}>
                拒绝
              </Button>
              <Button small tone="primary" onClick={() => void submit(true)}>
                允许一次
              </Button>
            </Row>
          </Column>
        )}
      </Card>
    )
  }
})

const errors = new Map(
  Object.entries({
    DENIED: '已拒绝此操作',
    TIMEOUT: '本轮对话超时，请缩短输入或稍后重试。',
    OUTPUT_LIMIT: '输出超过限制',
    STOP: '已停止生成',
    INTERRUPTED: '回复中断，未收到完整回答。',
    INTERRUPTED_TOOL: '本轮对话已中断。',
    STREAM_IDLE: '模型长时间未响应，已停止等待。',
    STREAM_IDLE_TOOL: '模型长时间未响应，已停止等待。',
    HISTORY_UNAVAILABLE: '无法保存历史消息。请检查本机存储和已执行的操作。',
    BEING_BUDGET: 'Being 对话额度不足，请在终端检查余额。',
    STEP_LIMIT_REACHED: '本轮达到步数上限，回答在完成前停止。',
    BUDGET_EXHAUSTED: '本轮输出 token 预算已用完，回答在完成前停止。',
    RUN_FAILED: '本轮执行失败。',
    BODY_UNAVAILABLE: '无法打开本机工作区，请检查 Being 资料中的「Body 权限」和服务启动目录。',
    MEMORY_LOOKUP_STOPPED: '查询记忆时未收到回复。',
    INVALID_ENDPOINT: 'Being 地址无效，请使用 HTTPS 或本机地址。',
    INVALID_REQUEST: '消息为空或过长，本机 Being 每次最多接收 4096 个字符。',
    INVALID_RESPONSE: 'Being 返回的数据格式无效，请检查网关地址和版本。',
    TRUNCATED_RESPONSE: 'Being 响应不完整，请重试或检查网关连接。',
    UNAUTHORIZED: 'Being 身份验证失败，请重新连接并检查访问令牌。',
    FORBIDDEN: 'Being 拒绝访问，请检查当前站点的访问权限。',
    BUSY: '请检查模型配置。若对话正在处理中，请稍后重试。',
    INVALID_APPROVAL: '授权请求无效，请重新发送消息。',
    APPROVAL_EXPIRED: '授权请求已过期，请重新发送消息。',
    HTTP_ERROR: 'Being 服务请求失败，请检查服务状态后重试。',
    PROVIDER_AUTH: '模型服务认证失败，请检查 API Key 和模型访问权限。',
    PROVIDER_RATE_LIMIT: '模型服务已限流或额度不足，请检查用量并稍后重试。',
    PROVIDER_UNAVAILABLE: '模型服务暂时不可用，请稍后重试。',
    PROVIDER_RESPONSE: '模型服务返回了无法解析的内容，请检查接口是否兼容 OpenAI 协议。',
    PROVIDER_REQUEST: '模型服务拒绝了请求，请检查 Base URL、模型名称和输入内容。',
    PROVIDER_NETWORK: 'Being 无法连接模型服务，请检查 Base URL 和 Being 所在机器的网络。',
  }),
)

const Waiting = mot<{ stop?: () => void }>(({ signal, onMount }) => {
  const seconds = signal(0)
  onMount(() => {
    const start = Date.now()
    const timer = setInterval(() => {
      seconds.value = Math.floor((Date.now() - start) / 1000)
    }, 1000)
    return () => clearInterval(timer)
  })
  return ({ stop }) => {
    const slow = seconds.value >= 10
    return (
      <Column gap={6}>
        <Row gap={8} alignItems="center">
          <Control
            component={Spinner}
            props={{ theme: themeOf('outline') }}
            width={18}
            height={18}
            flexShrink={0}
          />
          <Txt muted fontSize={13}>
            等待模型响应…
          </Txt>
        </Row>
        {slow && (
          <Row gap={8} alignItems="center">
            <Txt muted fontSize={12}>
              已等待 {seconds.value} 秒
            </Txt>
            {stop && (
              <Button small onClick={stop}>
                停止等待
              </Button>
            )}
          </Row>
        )}
      </Column>
    )
  }
})

function Failure({
  key,
  turn,
  error,
  retry,
}: {
  key?: string
  turn: Turn
  error: string
  retry: () => void
}) {
  // Older personal transcripts recorded a missing memory ref as RUN_FAILED.
  const tools = turn.parts.filter((part) => part.type === 'tool')
  const lookupStopped =
    error === 'RUN_FAILED' && tools.length > 0 && tools.every((tool) => tool.name === 'memory.read')
  const risk =
    error === 'INTERRUPTED_TOOL' ||
    error === 'STREAM_IDLE_TOOL' ||
    (error !== 'DENIED' && tools.length > 0 && !lookupStopped)
  const code = lookupStopped
    ? 'MEMORY_LOOKUP_STOPPED'
    : error === 'INTERRUPTED' && risk
      ? 'INTERRUPTED_TOOL'
      : error
  const c = palette.value
  const color = code === 'INTERRUPTED' ? c.muted : c.err
  const text = errors.get(code) ?? '连接中断，请检查 Being'
  return (
    <Column key={key} gap={6} alignItems="start">
      <Row gap={8}>
        <Icon icon={CircleAlert} color={color} />
        <Txt fontSize={13} color={color} flexShrink={1}>
          {text}
          {risk && '操作可能已执行。请先检查结果。'}
        </Txt>
      </Row>
      {!risk && code !== 'HISTORY_UNAVAILABLE' && (
        <Button small onClick={retry}>
          重试
        </Button>
      )}
    </Column>
  )
}

/** One part of an answer. The last one also carries the state of the turn. */
export function AgentPart({
  turn,
  index,
  memory,
  vote,
  reuse,
  stop,
  reply,
}: {
  turn: Turn
  index: number
  memory: Memory
  vote: Vote
  reuse: (s: string) => void
  stop?: () => void
  reply?: OptionsReplyHandler
}) {
  const active = !turn.error && !turn.usage
  const part = turn.parts[index]
  const last = index >= turn.parts.length - 1
  return (
    <Column gap={8}>
      {part?.type === 'tool' && (
        <ToolCard key="tool" tool={part} active={active} vote={vote} memory={memory} />
      )}
      {part?.type === 'reasoning' && (
        <Disclosure
          key="reasoning"
          title="思考过程"
          icon={Sparkles}
          open={active && last}
          memory={memory}
        >
          <Txt muted selectable fontSize={13}>
            {part.text}
          </Txt>
        </Disclosure>
      )}
      {part?.type === 'text' && (
        <Markdown
          key="text"
          text={part.text}
          onOptionsReply={turn.usage && reply}
          memory={memory}
        />
      )}
      {last && turn.thinking && <Waiting key="waiting" stop={stop} />}
      {last && turn.usage && (
        <Txt key="usage" muted fontSize={11}>
          {turn.usage.steps} 步 · {turn.usage.used} tokens
        </Txt>
      )}
      {last && turn.error && (
        <Failure key="failure" turn={turn} error={turn.error} retry={() => reuse(turn.message)} />
      )}
    </Column>
  )
}
