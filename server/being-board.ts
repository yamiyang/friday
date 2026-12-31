import type { Board, Card, Template } from '../packages/schema/src/index'
import type { openLibrary } from 'friday-being/client'

/** The plugin between Being and Chat. It turns native state into JSON and brings the cards that
 *  show it. Everything specific to a Being is in this file. Chat only stores, sends and draws. */
export type Insight = ReturnType<ReturnType<ReturnType<typeof openLibrary>['open']>['inspect']>

const label = (names: Record<string, string>, key: unknown) => names[String(key)] ?? String(key)
const feelings = {
  excitement: '兴奋',
  calm: '平静',
  satisfaction: '满足',
  frustration: '受挫',
  relief: '释然',
  disappointment: '失落',
}
const phases = { awake: '清醒', sleeping: '睡眠中', dormant: '休眠' }
const efforts = { low: '低', medium: '中', high: '高' }
const strategies = { direct: '直接回答', verify: '核实证据', explore: '探索可能' }
const outcomes = {
  none: '还没有互动',
  delivered: '已回复',
  stopped: '已停止',
  interrupted: '已中断',
}
const tones = { delivered: 'success', stopped: 'warning', interrupted: 'danger' }
const share = (value: number) => Math.max(0, Math.min(1, value))
const round = <T extends object>(values: T) =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      typeof value === 'number' ? Number(value.toFixed(3)) : value,
    ]),
  )

/** Shown to everyone who can see this Being. */
export function publicState(identity: { name: string; persona: string }, insight?: Insight) {
  return {
    name: identity.name,
    bio: identity.persona.trim().slice(0, 120),
    ...(insight && {
      mood: label(feelings, insight.state.emotion),
      energy: share(1 - insight.state.fatigue),
      phase: label(phases, insight.life.phase),
    }),
  }
}

/** Shown in one conversation only. Memories, dreams and budgets belong here, never in public. */
export function sessionState({ state, life, balance, critic, ...insight }: Insight) {
  return {
    at: insight.at,
    feeling: label(feelings, state.emotion),
    pleasure: share(state.pleasure / 100),
    score: Math.round(state.pleasure),
    strategy: label(strategies, state.strategy),
    effort: label(efforts, state.reasoningEffort),
    last: label(outcomes, state.lastTurn),
    affect: round(state.affect),
    trend: round({
      mood: state.mood,
      reliability: state.reliability,
      pressure: state.pressure,
      fatigue: state.fatigue,
    }),
    drives: round(state.drives),
    signals: { ...round(state.signals), cost: state.signals.cost ?? '—' },
    strategies: state.alternatives.map(({ strategy, score }) => ({
      name: label(strategies, strategy),
      ...round({
        preference: state.preferences[strategy],
        tendency: state.tendencies[strategy],
        score,
      }),
    })),
    recent: insight.recent.slice(-32).map(({ finished, outcome, strategy }) => ({
      at: finished,
      result: label(outcomes, outcome),
      strategy: label(strategies, strategy),
      tone: label(tones, outcome),
    })),
    turns: insight.recent.length,
    life: {
      phase: label(phases, life.phase),
      contacts: life.contacts,
      rests: life.rests,
      hour: life.sleepHour,
      zone: life.timeZone,
    },
    budget: {
      interactive: balance.interactive ?? '无限',
      maintenance: balance.maintenance,
      pending: !!balance.pending,
      critic: critic.remaining,
      criticLimit: critic.dailyTokens,
    },
    memory: insight.learned.map(({ label: title, text }) => ({ title, text })),
    dreams: insight.dreams.map(({ at, kind }) => ({
      at,
      kind: kind === 'dream' ? '后台做梦' : '休息',
    })),
    links: insight.links.map(({ a, b }) => ({ a, b })),
  }
}

export type Activity = { status: string; tool: string; steps: number; tokens: number }
export const idle: Activity = { status: '', tool: '', steps: 0, tokens: 0 }
type Event = { type: string; name?: string; title?: string }
export function activity(old: Activity, event: Event): Activity {
  const next = (status: string, tool = '') =>
    old.status === status && old.tool === tool ? old : { ...old, status, tool }
  switch (event.type) {
    case 'thinking':
    case 'reasoning':
    case 'result':
      return next('思考中')
    case 'text':
      return next('回复中')
    case 'tool':
      return next('使用工具', event.title ?? event.name)
    case 'approval':
      return next('等待授权', event.title ?? event.name)
    default:
      return old
  }
}

const own = (path: string, filter = '') => `{{session.being.${path}${filter && ' | ' + filter}}}`
const title = (text: string): Template => ({ type: 'text', text, strong: true })
const note = (text: string, when?: string): Template => ({
  type: 'text',
  text,
  tone: 'neutral',
  ...(when && { when }),
})
const metrics = (root: string, names: Record<string, string>, bars = false): Template => ({
  type: 'grid',
  children: Object.entries(names).map(([key, label]) => ({
    type: 'metric',
    label,
    text: own(`${root}.${key}`, bars ? 'percent' : ''),
    ...(bars && { value: own(`${root}.${key}`) }),
  })),
})

/** The owner can remove, restore or rewrite each of these. */
export const cards: Card[] = [
  {
    id: 'being.badge',
    name: '状态标签',
    slot: 'name.right',
    ui: {
      type: 'row',
      children: [
        { type: 'badge', text: '{{session.being.status}}', tone: 'info' },
        { type: 'badge', text: '{{public.being.mood}}', when: '!session.being.status' },
      ],
    },
  },
  {
    id: 'being.about',
    name: '简介和留言',
    slot: 'composer.top',
    ui: {
      type: 'column',
      children: [
        { type: 'text', text: '{{public.message}}' },
        { type: 'text', text: '{{public.being.bio}}', tone: 'neutral' },
      ],
    },
  },
  {
    id: 'being.state',
    name: '情绪状态',
    slot: 'panel',
    when: 'session.being.at',
    ui: {
      type: 'column',
      children: [
        {
          type: 'box',
          children: [
            {
              type: 'row',
              children: [
                { type: 'gauge', label: '愉悦度', text: own('score'), value: own('pleasure') },
                {
                  type: 'column',
                  children: [
                    title(own('feeling')),
                    note('当前倾向 · ' + own('strategy')),
                    note('目标推理强度 · ' + own('effort')),
                    {
                      type: 'progress',
                      value: own('trend.fatigue'),
                      label: '做梦需求 ' + own('trend.fatigue', 'percent'),
                    },
                  ],
                },
              ],
            },
          ],
        },
        metrics(
          'affect',
          { arousal: '唤醒度', control: '掌控感', relief: '释然感', disappointment: '失落感' },
          true,
        ),
        title(`近期互动 · ${own('turns')} 轮 · ${own('last')}`),
        {
          type: 'row',
          children: [
            {
              type: 'each',
              of: 'session.being.recent',
              ui: {
                type: 'mark',
                label: '{{item.at | time}} {{item.result}} {{item.strategy}}',
                tone: '{{item.tone}}',
              },
            },
          ],
        },
        {
          type: 'grid',
          children: [
            { type: 'metric', label: '即时情绪', text: own('affect.valence') },
            { type: 'metric', label: '持续心境', text: own('trend.mood') },
            { type: 'metric', label: '回复预期', text: own('trend.reliability') },
            { type: 'metric', label: '资源压力', text: own('trend.pressure') },
          ],
        },
        title(`${own('life.phase')} · 已交流 ${own('life.contacts')} 次`),
        note(`对话额度 ${own('budget.interactive')} · 维护额度 ${own('budget.maintenance')}`),
        note('有一轮对话正在执行或等待结算。', 'session.being.budget.pending'),
        title('内在驱动'),
        metrics(
          'drives',
          { curiosity: '好奇', achievement: '成就', conservation: '节约', affiliation: '联结' },
          true,
        ),
        {
          type: 'fold',
          title: '奖惩信号与策略评分',
          children: [
            metrics('signals', {
              progress: '进展',
              reward: '奖励',
              adaptation: '适应度',
              information: '新信息',
              social: '社交反馈',
              surprise: '意外程度',
              cost: '资源消耗',
            }),
            {
              type: 'grid',
              columns: 4,
              children: [
                ...['策略', '偏好', '长期倾向', '得分'].map(title),
                ...[0, 1, 2].flatMap((i) =>
                  ['name', 'preference', 'tendency', 'score'].map(
                    (key): Template => ({ type: 'text', text: own(`strategies.${i}.${key}`) }),
                  ),
                ),
              ],
            },
            note(`Critic 今日剩余 ${own('budget.critic')} / ${own('budget.criticLimit')} Token`),
          ],
        },
      ],
    },
  },
  {
    id: 'being.memory',
    name: '记忆',
    slot: 'panel',
    when: 'session.being.at',
    ui: {
      type: 'column',
      children: [
        title('长期记忆 · ' + own('memory', 'count')),
        note('这里展示 Being 当前返回的记忆目录，最多 12 条。终端和 Chat 共用同一份记忆。'),
        note('暂无可见记忆', '!session.being.memory'),
        {
          type: 'each',
          of: 'session.being.memory',
          ui: {
            type: 'box',
            children: [title('{{item.title}}'), { type: 'text', text: '{{item.text}}' }],
          },
        },
      ],
    },
  },
  {
    id: 'being.dreams',
    name: '梦境',
    slot: 'panel',
    when: 'session.being.at',
    ui: {
      type: 'column',
      children: [
        title('休息记录 · ' + own('life.rests')),
        note(`预计休息时间 ${own('life.hour')}:00 · ${own('life.zone')}`),
        note('最近 50 次睡眠与做梦记录，跨会话共享。后台做梦时可以继续聊天。'),
        note('暂无睡眠或做梦记录', '!session.being.dreams'),
        {
          type: 'each',
          of: 'session.being.dreams',
          ui: { type: 'text', text: '{{item.at | time}} · {{item.kind}}' },
        },
        title('当前记忆关联 · ' + own('links', 'count')),
        {
          type: 'each',
          of: 'session.being.links',
          ui: { type: 'text', text: '{{item.a}} ↔ {{item.b}}' },
        },
      ],
    },
  },
]
export const blank: Board['data'] = { message: '' }
