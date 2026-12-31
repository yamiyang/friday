import type { Card, Template } from '../../../../packages/schema/src/index'
import { own, title, note, metrics } from '../../template'

export default {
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
} satisfies Card
