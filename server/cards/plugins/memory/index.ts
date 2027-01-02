import type { Card } from '../../../../packages/schema/src/index'
import { own, title, note } from '../../template'

export default {
  id: 'being.memory',
  name: '记忆',
  slot: 'panel',
  when: 'session.being.at',
  ui: {
    type: 'column',
    children: [
      title('长期记忆 · ' + own('memory', 'count')),
      note('长期记忆是硬盘：保存长期事实和偏好，最多 12 条。终端和 Chat 共用同一份记忆。'),
      note('暂无可见记忆', '!session.being.memory'),
      {
        type: 'each',
        of: 'session.being.memory',
        ui: {
          type: 'box',
          children: [title('{{item.title}}'), { type: 'text', text: '{{item.text}}' }],
        },
      },
      title('手头备忘（RAM）· ' + own('memos', 'count')),
      note('手头备忘是 RAM：记录 Being 当前任务和承诺，完成或归档后不再显示。'),
      note('暂无手头备忘', '!session.being.memos'),
      {
        type: 'each',
        of: 'session.being.memos',
        ui: {
          type: 'box',
          children: [
            title('{{item.title}}'),
            note('{{item.status}} · P{{item.priority}}'),
            note('截止 {{item.due}}', 'item.due'),
          ],
        },
      },
    ],
  },
} satisfies Card
