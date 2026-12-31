import type { Card } from '../../../../packages/schema/src/index'

export default {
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
} satisfies Card
