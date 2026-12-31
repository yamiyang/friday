import type { Board } from '../packages/schema/src/index'

/** Connects a Being to its boards. Chat writes these values below `being`, apart from the owner's. */
type Insight = {
  state: { emotion: string; fatigue: number }
  life: { phase: string }
}
const moods: Record<string, string> = {
  calm: '平静',
  satisfaction: '满足',
  relief: '释然',
  frustration: '受挫',
  disappointment: '失落',
  excitement: '兴奋',
}
const phases: Record<string, string> = { awake: '清醒', sleeping: '睡眠中', dormant: '休眠' }

export function publicState(identity: { name: string; persona: string }, insight?: Insight) {
  return {
    name: identity.name,
    bio: identity.persona.trim().slice(0, 120),
    ...(insight && {
      mood: moods[insight.state.emotion] ?? insight.state.emotion,
      energy: Math.max(0, Math.min(1, 1 - insight.state.fatigue)),
      phase: phases[insight.life.phase] ?? insight.life.phase,
    }),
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

/** Shown until the owner saves cards for this Being. */
export const defaultBoard: Board = {
  data: { message: '' },
  cards: [
    {
      name: '状态',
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
  ],
}
