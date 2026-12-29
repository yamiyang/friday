import { useState } from 'react'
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
function ToolCard({ tool, active, vote }: { tool: Tool; active: boolean; vote: Vote }) {
  const [choice, choose] = useState<boolean>()
  const [failed, fail] = useState(false)
  const waiting = tool.status === 'approval' && active
  const done = tool.status === 'done'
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
    fail(false)
    choose(allow)
    try {
      await vote(tool.id, allow)
    } catch {
      fail(true)
      choose(undefined)
    }
  }
  return (
    <div className={'tool ' + (waiting ? 'ask' : '')}>
      <details open={waiting || done}>
        <summary>
          {waiting ? <ShieldAlert /> : <Terminal />}
          <strong>{tool.name}</strong>
          <small>
            {done && <Check />}
            {status}
          </small>
          <ChevronRight className="caret" />
        </summary>
        <div className="tool-body">
          <span>调用参数</span>
          <pre>{JSON.stringify(tool.args, null, 2)}</pre>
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
          {failed && <span role="alert">授权失败，请重试</span>}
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
}

const errors: Record<string, string> = {
  DENIED: '已拒绝此操作',
  TIMEOUT: '本轮对话超时',
  OUTPUT_LIMIT: '输出超过限制',
  STOP: '已停止生成',
  RUN_FAILED: '本轮执行失败',
}

export function AgentTurn({
  turn,
  vote,
  reuse,
  reply,
}: {
  turn: Turn
  vote: Vote
  reuse: (s: string) => void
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
      {turn.thinking && (
        <div className="thinking">
          <LoaderCircle className="spin" />
          正在思考…
        </div>
      )}
      {turn.usage && (
        <div className="metrics">
          {turn.usage.steps} 步 · {turn.usage.used} tokens
        </div>
      )}
      {turn.error && (
        <div className="failure">
          <CircleAlert />
          {errors[turn.error] || '连接中断，请检查 Agent'}
          <button className="btn ghost small" onClick={() => reuse(turn.message)}>
            重试
          </button>
        </div>
      )}
    </div>
  )
}
