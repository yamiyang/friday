import type { Board } from '../../packages/schema/src/index'
import type { openLibrary } from '@kinyo/being/client'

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
const moods: Record<string, string> = {
  excitement: '🤩',
  calm: '😌',
  satisfaction: '😊',
  frustration: '😣',
  relief: '😮‍💨',
  disappointment: '😞',
}
const mood = (key: unknown) => moods[String(key)] ?? ''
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
      moodEmoji: mood(insight.state.emotion),
      energy: share(1 - insight.state.fatigue),
      phase: label(phases, insight.life.phase),
    }),
  }
}

export type BeingMemo = {
  id: string
  title: string
  notes: string
  status: string
  priority: number
  due: string | null
  tags: string[]
  session_id: string | null
  updated_at: number
}

/** Shown in one conversation only. Memories, memos, dreams and budgets belong here, never in public. */
export function sessionState(input: Insight) {
  const { state, life, balance, critic, memos: rawMemos, ...insight } = input as Insight & {
    memos?: BeingMemo[]
  }
  const memos = (rawMemos ?? [])
    .filter((memo) => memo.status === 'todo' || memo.status === 'doing')
    .slice(0, 12)
    .map(({ id, title, notes, status, priority, due, tags, session_id, updated_at }) => ({
      id,
      title,
      notes,
      status,
      priority,
      due,
      tags,
      session_id,
      updated_at,
    }))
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
    memos,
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

export const blank: Board['data'] = { message: '' }
