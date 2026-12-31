import type { Card } from '../../../../packages/schema/src/index'
import { own, title, note } from '../../template'

export default {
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
} satisfies Card
