import type { Card } from '../../../../packages/schema/src/index'

export default {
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
} satisfies Card
