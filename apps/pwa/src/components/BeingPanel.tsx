import { Column, mot, Paint, Row, View } from 'motmot'
import { Activity, ArrowLeftRight, BookOpen, MoonStar, RefreshCw } from 'lucide'
import { z } from 'zod'
import type { Chat } from '../model'
import { agentSeed, postPersonal } from '../personal'
import { palette, SANS } from '../theme'
import { Dialog } from './Dialog'
import {
  Alert,
  Avatar,
  Button,
  Card,
  Disclosure,
  Heading,
  Icon,
  IconButton,
  Line,
  TabBar,
  Track,
  Txt,
} from './ui'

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
type Being = z.infer<typeof snapshot>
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

const Small = ({ children }: { children: string }) => (
  <Txt muted fontSize={12}>
    {children}
  </Txt>
)

type Metric = { label: string; value: string; track?: number }
/** Motmot lays out one line per row, so split the grid into pairs. */
function Grid({ items }: { items: Metric[] }) {
  const pairs = items.flatMap((_, i) => (i % 2 ? [] : [items.slice(i, i + 2)]))
  return (
    <Column gap={6}>
      {pairs.map((pair, i) => (
        <Row key={i} gap={6}>
          {pair.map(({ label, value, track }) => (
            <Column
              key={label}
              flex={1}
              gap={5}
              padding={9}
              borderRadius={8}
              backgroundColor={palette.value.bg}
            >
              <Row justifyContent="space-between">
                <Small>{label}</Small>
                <Txt fontSize={12} fontWeight={600}>
                  {value}
                </Txt>
              </Row>
              {track !== undefined && <Track value={track} height={4} />}
            </Column>
          ))}
          {pair.length === 1 && <View flex={1} />}
        </Row>
      ))}
    </Column>
  )
}
const metrics = (items: Partial<Record<keyof typeof names, number | null>>): Metric[] =>
  Object.entries(items).map(([key, v]) => ({
    label: names[key as keyof typeof names],
    value: v === null ? '—' : String(decimal(v)),
  }))

function Gauge({ value }: { value: number }) {
  const c = palette.value
  return (
    <Paint
      width={92}
      height={92}
      flexShrink={0}
      semantics={{ role: 'img', name: `愉悦度 ${Math.round(value)}` }}
      render={({ ctx, width, height }) => {
        const ring = (color: string, share: number) => {
          ctx.beginPath()
          ctx.arc(width / 2, height / 2, width / 2 - 5, -Math.PI / 2, (share * 2 - 0.5) * Math.PI)
          ctx.strokeStyle = color
          ctx.stroke()
        }
        ctx.lineWidth = 7
        ring(c.line, 1)
        ring(c.ok, Math.max(0, Math.min(1, value / 100)))
        ctx.textAlign = 'center'
        ctx.fillStyle = c.fg
        ctx.font = '600 24px ' + SANS
        ctx.fillText(String(Math.round(value)), width / 2, height / 2 + 5)
        ctx.fillStyle = c.muted
        ctx.font = '11px ' + SANS
        ctx.fillText('愉悦度', width / 2, height / 2 + 21)
      }}
    />
  )
}

function Overview({ view }: { view: Being }) {
  const c = palette.value
  const { state: s, recent } = view
  const colors = { delivered: c.ok, interrupted: c.err, stopped: c.warn }
  return (
    <Column gap={12}>
      <Card fill={c.bg}>
        <Row gap={16} alignItems="center">
          <Gauge value={s.pleasure} />
          <Column flex={1} gap={4}>
            <Heading fontSize={18}>{feelings[s.emotion]}</Heading>
            <Small>{'当前倾向 · ' + strategies[s.strategy]}</Small>
            <Small>{'目标推理强度 · ' + effort[s.reasoningEffort]}</Small>
            <Small>{'做梦需求 ' + pct(s.fatigue)}</Small>
            <Track value={s.fatigue} />
          </Column>
        </Row>
      </Card>
      <Grid
        items={(Object.keys(axes) as (keyof typeof axes)[]).map((key) => ({
          label: axes[key],
          value: pct(s.affect[key]),
          track: s.affect[key],
        }))}
      />
      <Row alignItems="center" justifyContent="space-between">
        <Heading>近期互动 · {recent.length} 轮</Heading>
        <Small>{results[s.lastTurn]}</Small>
      </Row>
      {recent.length > 0 && (
        <Row
          gap={3}
          height={18}
          semantics={{
            role: 'img',
            name: recent
              .slice(-32)
              .map((r) => `${stamp(r.finished)} ${results[r.outcome]} ${strategies[r.strategy]}`)
              .join('；'),
          }}
        >
          {recent.slice(-32).map((r, i) => (
            <View key={i} flex={1} borderRadius={2} backgroundColor={colors[r.outcome]} />
          ))}
        </Row>
      )}
      <Grid
        items={metrics({
          valence: s.affect.valence,
          mood: s.mood,
          reliability: s.reliability,
          pressure: s.pressure,
        })}
      />
      <Column gap={2}>
        <Heading>
          {{ awake: '清醒', sleeping: '睡眠中', dormant: '休眠' }[view.life.phase]} · 已交流{' '}
          {view.life.contacts} 次
        </Heading>
        <Small>
          {`对话额度 ${view.balance.interactive} · 维护额度 ${view.balance.maintenance}`}
        </Small>
      </Column>
      {view.balance.pending && <Small>有一轮对话正在执行或等待结算。</Small>}
      <Heading>内在驱动</Heading>
      <Grid
        items={Object.entries(s.drives).map(([key, v]) => ({
          label: names[key as keyof typeof names],
          value: pct(v),
          track: v,
        }))}
      />
      <Disclosure title="奖惩信号与策略评分">
        <Column gap={10}>
          <Heading>最近一轮</Heading>
          <Grid items={metrics(s.signals)} />
          <Column gap={6}>
            {[
              ['策略', '偏好', '长期倾向', '得分'],
              ...s.alternatives.map(({ strategy: k, score }) => [
                strategies[k],
                String(decimal(s.preferences[k])),
                String(decimal(s.tendencies[k])),
                String(decimal(score)),
              ]),
            ].map((row, i) => (
              <Row key={i} gap={8}>
                {row.map((cell, j) => (
                  <Txt key={j} flex={1} fontSize={12} fontWeight={i ? 400 : 600}>
                    {cell}
                  </Txt>
                ))}
              </Row>
            ))}
          </Column>
          <Small>
            {`Critic 今日剩余 ${view.critic.remaining} / ${view.critic.dailyTokens} Token`}
          </Small>
        </Column>
      </Disclosure>
    </Column>
  )
}

function Memory({ view }: { view: Being }) {
  return (
    <Column gap={10}>
      <Heading>长期记忆 · {view.learned.length}</Heading>
      <Small>
        这里展示 Friday Being 当前返回的记忆目录，最多 12 条。终端和 Chat 共用同一份记忆。
      </Small>
      {!view.learned.length && <Small>暂无可见记忆</Small>}
      {view.learned.map((m) => (
        <Card key={m.id}>
          <Txt fontWeight={600}>{m.label}</Txt>
          <Txt selectable fontSize={13}>
            {m.text}
          </Txt>
        </Card>
      ))}
    </Column>
  )
}

function Dreams({ view }: { view: Being }) {
  return (
    <Column gap={10}>
      <Card>
        <Row gap={12} alignItems="center">
          <Icon icon={MoonStar} size={26} />
          <Column flex={1}>
            <Heading>休息记录 · {view.life.rests}</Heading>
            <Small>{`预计休息时间 ${view.life.sleepHour}:00 · ${view.life.timeZone}`}</Small>
          </Column>
        </Row>
      </Card>
      <Small>最近 50 次睡眠与做梦记录，跨会话共享。后台做梦时可以继续聊天。</Small>
      {!view.dreams.length && <Small>暂无睡眠或做梦记录</Small>}
      {view.dreams.map((d) => (
        <Txt key={d.id} fontSize={13}>
          {stamp(d.at)} · {d.kind === 'dream' ? '后台做梦' : '休息'}
        </Txt>
      ))}
      <Heading>当前记忆关联 · {view.links.length}</Heading>
      {view.links.map(({ a, b }, i) => (
        <Row key={i} gap={8} alignItems="center">
          <Txt fontSize={13} flex={1}>
            {a}
          </Txt>
          <Icon icon={ArrowLeftRight} size={15} />
          <Txt fontSize={13} flex={1}>
            {b}
          </Txt>
        </Row>
      ))}
    </Column>
  )
}

const tabs = [
  { value: '状态', label: '状态', icon: Activity },
  { value: '记忆', label: '记忆', icon: BookOpen },
  { value: '梦境', label: '梦境', icon: MoonStar },
] as const

export const BeingPanel = mot<{ chat: Chat; onClose: () => void }>(({ signal, onMount }) => {
  const tab = signal<(typeof tabs)[number]['value']>('状态')
  const view = signal<Being | undefined>(undefined)
  const status = signal<'loading' | 'failed' | 'ready'>('loading')
  const control = new AbortController()
  let agent = ''
  let session: string | undefined

  async function refresh() {
    const { signal: closed } = control
    const limit = AbortSignal.any([closed, AbortSignal.timeout(12000)])
    status.value = 'loading'
    try {
      const res = await postPersonal('being', { agent, session, op: 'inspect' }, limit)
      if (!res.ok) throw Error()
      const next = snapshot.parse(await res.json())
      limit.throwIfAborted()
      view.value = next
      status.value = 'ready'
    } catch {
      if (!closed.aborted) status.value = 'failed'
    }
  }
  onMount(() => {
    void refresh()
    return () => control.abort()
  })

  return ({ chat, onClose }) => {
    agent = chat.selected.value!
    session = chat.conversations.historyFor(agent, chat.latest(agent)).session
    const current = view.value
    return (
      <Dialog title="Being 状态" wide onClose={onClose}>
        <Row gap={10} alignItems="center">
          <Avatar seed={agentSeed(agent)} size={38} />
          <Column flex={1}>
            <Line weight={600}>{chat.profileOf()!.name}</Line>
            <Small>{current ? '更新于 ' + stamp(current.at) : '个人空间'}</Small>
          </Column>
          <IconButton
            icon={RefreshCw}
            size={16}
            label="刷新状态"
            disabled={status.value === 'loading'}
            onClick={() => void refresh()}
          />
        </Row>
        <TabBar
          options={tabs}
          value={tab.value}
          onChange={(value) => {
            tab.value = value
          }}
        />
        {status.value === 'failed' ? (
          <Row gap={10} alignItems="center" justifyContent="space-between">
            <Alert text="状态读取失败，请重试。" />
            <Button small onClick={() => void refresh()}>
              重试
            </Button>
          </Row>
        ) : !current ? (
          <Txt muted>正在读取状态…</Txt>
        ) : tab.value === '状态' ? (
          <Overview view={current} />
        ) : tab.value === '记忆' ? (
          <Memory view={current} />
        ) : (
          <Dreams view={current} />
        )}
      </Dialog>
    )
  }
})
