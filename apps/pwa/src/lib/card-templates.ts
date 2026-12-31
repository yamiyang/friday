import type { Card, Template } from '@friday/schema'

export type Scope = 'public' | 'session'

/** Starting points for a card. Adding one also adds its empty fields to the JSON. */
export const templates: Record<string, (scope: Scope) => Card> = {
  备忘录: (scope) => ({
    name: '备忘录',
    slot: 'composer.top',
    ui: list(scope + '.memo', '备忘录'),
  }),
  状态: (scope) => ({
    name: '状态',
    slot: 'name.right',
    ui: { type: 'badge', text: `{{${scope}.status}}`, tone: 'info' },
  }),
  留言: (scope) => ({
    name: '留言',
    slot: 'composer.top',
    ui: { type: 'markdown', text: `{{${scope}.message}}` },
  }),
  进度: (scope) => ({
    name: '进度',
    slot: 'composer.top',
    when: scope + '.goal.name',
    ui: {
      type: 'progress',
      value: `{{${scope}.goal.progress}}`,
      label: `{{${scope}.goal.name}} {{${scope}.goal.progress | percent}}`,
    },
  }),
}

function list(path: string, title: string): Template {
  return {
    type: 'column',
    // The first entry decides whether the title is worth showing.
    when: path + '.0',
    children: [
      { type: 'text', text: title, tone: 'neutral' },
      { type: 'each', of: path, ui: { type: 'text', text: '· {{item}}', when: 'item' } },
    ],
  }
}
