import { scene } from './muser/scene'
import { useEffect, useState } from 'react'
import {
  Check,
  ChevronRight,
  Copy,
  LoaderCircle,
  Sparkles,
  Terminal,
  ShieldAlert,
  CircleAlert,
} from 'lucide-react'
import { agentErrorCode } from './agent'
import { Markdown } from './components/Markdown'
import type { OptionsReplyHandler } from './lib/options'
import type { Turn, Tool } from './timeline'

export function CopyButton({ value, label }: { value: string; label?: string }) {
  const [status, set] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      set('已复制')
    } catch {
      set('复制失败，请手动复制')
    }
    setTimeout(() => set(''), 1800)
  }
  return (
    <button
      className={label ? 'btn' : 'icon-btn'}
      onClick={copy}
      type="button"
      aria-label={label || '复制'}
    >
      {status === '已复制' ? <Check /> : <Copy />}
      {status || label}
    </button>
  )
}

type Vote = (id: string, allow: boolean) => Promise<void>
const ToolCard = scene<
  { tool: Tool; active: boolean; vote: Vote },
  { choice: boolean | undefined; failed: string }
>(
  () => ({ choice: undefined, failed: '' }),
  ({ tool, active, vote }, { choice, failed }, patch) => {
    const waiting = tool.status === 'approval' && active
    const done = tool.status === 'done'
    const feeling = tool.name === 'introspect' && !waiting && Object.keys(tool.args).length === 0
    const status = done
      ? '已完成'
      : !active
        ? '已结束'
        : !waiting
          ? '执行中'
          : choice === undefined
            ? '需要授权'
            : choice
              ? '已允许'
              : '已拒绝'
    async function submit(allow: boolean) {
      patch({ failed: '', choice: allow })
      try {
        await vote(tool.id, allow)
      } catch (error) {
        patch({
          failed: errors.get(agentErrorCode(error)) ?? '授权失败，请重试',
          choice: undefined,
        })
      }
    }
    return (
      <div data-muser="tool" className={'tool ' + (waiting ? 'ask' : '')}>
        <details open={waiting || done}>
          <summary>
            {waiting ? <ShieldAlert /> : feeling ? <Sparkles /> : <Terminal />}
            <strong>{feeling ? '内省' : tool.name}</strong>
            <small>
              {done && <Check />}
              {status}
            </small>
            <ChevronRight className="caret" />
          </summary>
          <div className="tool-body">
            {!feeling && (
              <>
                <span>调用参数</span>
                <pre>{JSON.stringify(tool.args, null, 2)}</pre>
              </>
            )}
            {done && (
              <>
                <div>
                  执行结果 <CopyButton value={tool.result!} />
                </div>
                <pre>{tool.result || '（无输出）'}</pre>
              </>
            )}
          </div>
        </details>
        {waiting && choice === undefined && (
          <div className="vote">
            {tool.name === 'sandbox.exec' && (
              <p className="host-warning">本机终端，命令可访问工作区之外的文件</p>
            )}
            {failed && <span role="alert">{failed}</span>}
            <button className="btn small" onClick={() => submit(false)}>
              拒绝
            </button>
            <button className="btn primary small" onClick={() => submit(true)}>
              允许一次
            </button>
          </div>
        )}
      </div>
    )
  },
)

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
    RUN_FAILED: '本轮执行失败。',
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

function Waiting({ stop }: { stop?: () => void }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <div className="thinking">
      <LoaderCircle className="spin" />
      <span role="status">等待模型响应…</span>
      {seconds >= 10 && (
        <>
          <span aria-hidden="true">已等待 {seconds} 秒</span>
          {stop && (
            <button className="btn ghost small" onClick={stop}>
              停止等待
            </button>
          )}
        </>
      )}
    </div>
  )
}

function Failure({ turn, error, retry }: { turn: Turn; error: string; retry: () => void }) {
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
  const interrupted = code === 'INTERRUPTED'
  return (
    <div className={interrupted ? 'row-center muted' : 'failure'}>
      {!interrupted && <CircleAlert />}
      {errors.get(code) ?? '连接中断，请检查 Being'}
      {risk && '操作可能已执行。请先检查结果。'}
      {!risk && code !== 'HISTORY_UNAVAILABLE' && (
        <button className="btn ghost small" onClick={retry}>
          重试
        </button>
      )}
    </div>
  )
}

export function AgentTurn({
  turn,
  vote,
  reuse,
  stop,
  reply,
}: {
  turn: Turn
  vote: Vote
  reuse: (s: string) => void
  stop?: () => void
  reply?: OptionsReplyHandler
}) {
  const active = !turn.error && !turn.usage
  return (
    <div className="agent-turn">
      {turn.parts.map((p, i) => {
        if (p.type === 'tool') return <ToolCard key={i} tool={p} active={active} vote={vote} />
        if (p.type === 'reasoning')
          return (
            <details key={i} className="reason" open={active && i === turn.parts.length - 1}>
              <summary>
                <Sparkles />
                思考过程
                <ChevronRight className="caret" />
              </summary>
              <div>{p.text}</div>
            </details>
          )
        return (
          <div data-testid="answer" key={i}>
            <Markdown text={p.text} onOptionsReply={turn.usage && reply} />
          </div>
        )
      })}
      {turn.thinking && <Waiting stop={stop} />}
      {turn.usage && (
        <div className="metrics">
          {turn.usage.steps} 步 · {turn.usage.used} tokens
        </div>
      )}
      {turn.error && <Failure turn={turn} error={turn.error} retry={() => reuse(turn.message)} />}
    </div>
  )
}
