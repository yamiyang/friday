import { useEffect, useState } from 'react'
import { Activity, BookOpen, MoonStar, RefreshCw, ArrowLeftRight, ChevronDown } from 'lucide-react'
import { z } from 'zod'
import { agentSeed, postPersonal } from '../personal'
import { Avatar } from './Avatar'
import { Dialog } from './Dialog'
import './being.css'

const strategy = z.enum(['direct', 'verify', 'explore'])
const outcome = z.enum(['delivered', 'interrupted', 'stopped'])
const n = z.number()
const weights = z.object({ direct: n, verify: n, explore: n })
const snapshot = z.object({
  at: n,
  life: z.object({
    phase: z.enum(['awake', 'sleeping', 'dormant']),
    sleepHour: n,
    timeZone: z.string(),
    contacts: n,
    rests: n,
  }),
  balance: z.object({ interactive: n, maintenance: n, pending: z.string().nullable() }),
  critic: z.object({ dailyTokens: n, remaining: n }),
  learned: z.array(
    z.object({ id: z.string(), label: z.string(), text: z.string(), status: z.string() }),
  ),
  links: z.array(z.object({ a: z.string(), b: z.string() })),
  recent: z.array(z.object({ finished: n, outcome, strategy })),
  state: z.object({
    emotion: z.enum([
      'calm',
      'satisfaction',
      'relief',
      'frustration',
      'disappointment',
      'excitement',
    ]),
    pleasure: n,
    affect: z.object({ valence: n, arousal: n, control: n, relief: n, disappointment: n }),
    reasoningEffort: z.enum(['low', 'medium', 'high']),
    valence: n,
    mood: n,
    fatigue: n,
    pressure: n,
    reliability: n,
    strategy,
    lastTurn: z.union([outcome, z.literal('none')]),
    drives: z.object({ curiosity: n, conservation: n, achievement: n, affiliation: n }),
    signals: z.object({
      progress: n,
      reward: n,
      adaptation: n,
      information: n,
      social: n,
      surprise: n,
      cost: n.nullable(),
    }),
    preferences: weights,
    tendencies: weights,
    alternatives: z.array(z.object({ strategy, score: n })),
  }),
  dreams: z.array(z.object({ id: n, at: n, kind: z.enum(['sleep', 'dream']) })),
})
type View = z.infer<typeof snapshot>
const feelings = {
  excitement: '兴奋',
  calm: '平静',
  satisfaction: '满足',
  frustration: '受挫',
  relief: '释然',
  disappointment: '失落',
}
const effort = { low: '低', medium: '中', high: '高' }
const axes = {
  arousal: '唤醒度',
  control: '掌控感',
  relief: '释然感',
  disappointment: '失落感',
} as const
const strategies = { direct: '直接回答', verify: '核实证据', explore: '探索可能' }
const results = {
  none: '还没有互动',
  delivered: '已回复',
  stopped: '已停止',
  interrupted: '已中断',
}
const names = {
  valence: '即时情绪',
  mood: '持续心境',
  reliability: '回复预期',
  pressure: '资源压力',
  curiosity: '好奇',
  conservation: '节约',

  achievement: '成就',
  affiliation: '联结',
  progress: '进展',
  reward: '奖励',
  adaptation: '适应度',
  information: '新信息',
  social: '社交反馈',
  surprise: '意外程度',
  cost: '资源消耗',
}
const pct = (v: number) => Math.round(v * 100) + '%'
const decimal = (v: number) => Number(v.toFixed(3))
const stamp = (v: number) =>
  new Date(v).toLocaleString('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
function Metrics({ items }: { items: Partial<Record<keyof typeof names, number | null>> }) {
  return (
    <div className="bp-metrics">
      {Object.entries(items).map(([key, v]) => (
        <div key={key}>
          <span>{names[key as keyof typeof names]}</span>
          <b>{v === null ? '—' : decimal(v)}</b>
        </div>
      ))}
    </div>
  )
}

function Overview({ view }: { view: View }) {
  const { state: s, recent } = view
  return (
    <>
      <section className="bp-hero">
        <div
          className="bp-gauge"
          style={{ background: `conic-gradient(var(--jade) ${s.pleasure}%, var(--line) 0)` }}
        >
          <div>
            <strong>{Math.round(s.pleasure)}</strong>
            <span>愉悦度</span>
          </div>
        </div>
        <div className="bp-mood">
          <h3>{feelings[s.emotion]}</h3>
          <p>当前倾向 · {strategies[s.strategy]}</p>
          <p>目标推理强度 · {effort[s.reasoningEffort]}</p>
          <div className="bp-line">
            做梦需求 <b>{pct(s.fatigue)}</b>
          </div>
          <div className="bp-track">
            <i style={{ width: pct(s.fatigue) }} />
          </div>
        </div>
      </section>
      <div className="bp-metrics bp-axes">
        {(Object.keys(axes) as (keyof typeof axes)[]).map((key) => (
          <div key={key}>
            <span>{axes[key]}</span>
            <b>{pct(s.affect[key])}</b>
            <div className="bp-track">
              <i style={{ width: pct(s.affect[key]) }} />
            </div>
          </div>
        ))}
      </div>
      <div className="bp-line">
        <h4>近期互动 · {recent.length} 轮</h4>
        <span>{results[s.lastTurn]}</span>
      </div>
      {recent.length > 0 && (
        <div className="bp-rhythm">
          {recent.slice(-32).map((r, i) => (
            <i
              key={i}
              className={r.outcome}
              title={
                stamp(r.finished) + ' · ' + results[r.outcome] + ' · ' + strategies[r.strategy]
              }
            />
          ))}
        </div>
      )}
      <Metrics
        items={{
          valence: s.affect.valence,
          mood: s.mood,
          reliability: s.reliability,
          pressure: s.pressure,
        }}
      />
      <div className="bp-line">
        <h4>
          {{ awake: '清醒', sleeping: '睡眠中', dormant: '休眠' }[view.life.phase]} · 已交流{' '}
          {view.life.contacts} 次
        </h4>
        <span>
          对话额度 {view.balance.interactive} · 维护额度 {view.balance.maintenance}
        </span>
      </div>
      {view.balance.pending && <p>有一轮对话正在执行或等待结算。</p>}
      <h4>内在驱动</h4>
      <div className="bp-drives">
        {Object.entries(s.drives).map(([key, v]) => (
          <div key={key}>
            <span>{names[key as keyof typeof names]}</span>
            <div className="bp-track">
              <i style={{ width: pct(v) }} />
            </div>
            <b>{pct(v)}</b>
          </div>
        ))}
      </div>
      <details className="bp-expand">
        <summary>
          奖惩信号与策略评分
          <ChevronDown size={16} />
        </summary>
        <h4>最近一轮</h4>
        <Metrics items={s.signals} />
        <table>
          <thead>
            <tr>
              <th>策略</th>
              <th>偏好</th>
              <th>长期倾向</th>
              <th>得分</th>
            </tr>
          </thead>
          <tbody>
            {s.alternatives.map(({ strategy: k, score }) => (
              <tr key={k}>
                <td>{strategies[k]}</td>
                <td>{decimal(s.preferences[k])}</td>
                <td>{decimal(s.tendencies[k])}</td>
                <td>{decimal(score)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Critic 今日剩余 {view.critic.remaining} / {view.critic.dailyTokens} Token
        </p>
      </details>
    </>
  )
}

function Memory({ view }: { view: View }) {
  return (
    <>
      <h4>长期记忆 · {view.learned.length}</h4>
      <p>这里展示 Friday Being 当前返回的记忆目录，最多 12 条。终端和 Chat 共用同一份记忆。</p>
      {view.learned.length ? (
        view.learned.map((m) => (
          <div className="bp-note" key={m.id}>
            <strong>{m.label}</strong>
            <p>{m.text}</p>
          </div>
        ))
      ) : (
        <p>暂无可见记忆</p>
      )}
    </>
  )
}
function Dreams({ view }: { view: View }) {
  return (
    <>
      <div className="bp-night">
        <MoonStar size={28} />
        <div>
          <h4>休息记录 · {view.life.rests}</h4>
          <p>
            预计休息时间 {view.life.sleepHour}:00 · {view.life.timeZone}
          </p>
        </div>
      </div>
      <p>最近 50 次睡眠与做梦记录，跨会话共享。后台做梦时可以继续聊天。</p>
      {view.dreams.length ? (
        view.dreams.map((d) => (
          <div className="bp-note" key={d.id}>
            {stamp(d.at)} · {d.kind === 'dream' ? '后台做梦' : '休息'}
          </div>
        ))
      ) : (
        <p>暂无睡眠或做梦记录</p>
      )}
      <h4>当前记忆关联 · {view.links.length}</h4>
      {view.links.map(({ a, b }, i) => (
        <div className="bp-edge" key={i}>
          <span>{a}</span>
          <ArrowLeftRight size={15} />
          <span>{b}</span>
        </div>
      ))}
    </>
  )
}
const tabs = [
  ['状态', Activity],
  ['记忆', BookOpen],
  ['梦境', MoonStar],
] as const
export function BeingPanel({
  agent,
  name,
  session,

  close,
}: {
  agent: string
  name: string
  session?: string

  close: () => void
}) {
  const [tab, setTab] = useState('状态')
  const [view, setView] = useState<View>()
  const [request, run] = useState(0)
  const [status, set] = useState<'loading' | 'failed' | 'ready'>('loading')
  useEffect(() => {
    const control = new AbortController()
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(12000)])
    set('loading')
    void (async () => {
      try {
        const res = await postPersonal('being', { agent, session, op: 'inspect' }, signal)
        if (!res.ok) throw Error()
        const next = snapshot.parse(await res.json())
        signal.throwIfAborted()
        setView(next)
        set('ready')
      } catch {
        if (!control.signal.aborted) set('failed')
      }
    })()
    return () => control.abort()
  }, [agent, session, request])
  const refresh = () => run(request + 1)
  return (
    <Dialog title="Being 状态" onClose={close} wide>
      <section className="bp">
        <div className="bp-line">
          <Avatar seed={agentSeed(agent)} size={38} />
          <div className="bp-owner">
            <strong>{name}</strong>
            <small>{view ? '更新于 ' + stamp(view.at) : '个人空间'}</small>
          </div>
          <button
            className="icon-btn"
            title="刷新状态"
            aria-label="刷新状态"
            onClick={refresh}
            disabled={status === 'loading'}
          >
            <RefreshCw size={16} />
          </button>
        </div>
        <div className="bp-tabs">
          {tabs.map(([label, Icon]) => (
            <button key={label} aria-pressed={tab === label} onClick={() => setTab(label)}>
              <Icon size={15} />
              {label}
            </button>
          ))}
        </div>
        {status === 'failed' ? (
          <div className="bp-line">
            <p role="alert">状态读取失败，请重试。</p>
            <button className="btn small" onClick={refresh}>
              重试
            </button>
          </div>
        ) : !view ? (
          <p role="status">正在读取状态…</p>
        ) : tab === '状态' ? (
          <Overview view={view} />
        ) : tab === '记忆' ? (
          <Memory view={view} />
        ) : (
          <Dreams view={view} />
        )}
      </section>
    </Dialog>
  )
}
