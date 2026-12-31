import { Column } from 'motmot'
import { afterEach, expect, it, vi } from 'vitest'
import {
  messageRegistry,
  type MessageContext,
  type MessagePlugin,
} from '../../src/cards/host/message'
import active from '../../src/cards/plugins/execution-live'
import history from '../../src/cards/plugins/execution-history'
import { live } from './fixture'
import { close, gone, see, absent } from './canvas'
const context: MessageContext = {
  agent: 'a',
  senderId: 'a',
  messageId: 'm',
  sessionId: 's',
  turnId: 't',
  createdAt: 1,
  status: 'running',
  data: {},
  show: vi.fn(),
}
afterEach(close)
it('allows independent installation and removal without changing the conversation or sibling cards', () => {
  const broken: MessagePlugin = {
    id: 'broken',
    name: '异常',
    slot: 'message.before',
    render() {
      throw Error()
    },
  }
  expect(
    messageRegistry([history])({ ...context, status: 'completed' }, 'before', [history.id]),
  ).toEqual([])
  expect(
    messageRegistry([history])({ ...context, status: 'completed' }, 'before', ['unrelated']),
  ).toHaveLength(1)
  expect(() => messageRegistry([broken, broken])).toThrow('Duplicate')
  expect(messageRegistry([])(context, 'before')).toEqual([])
  expect(
    messageRegistry([broken, history])({ ...context, status: 'completed' }, 'before'),
  ).toHaveLength(1)
  expect(messageRegistry([broken])({ ...context, status: 'completed' }, 'before')).toEqual([])
  expect(
    messageRegistry([{ ...broken, slot: 'message.after', render: () => <Column /> }])(
      context,
      'after',
    ),
  ).toHaveLength(1)
})
it('never shows data from another message, and hides the live slot on completion', async () => {
  const render = messageRegistry([active])
  const data = (detail: string, truncated: boolean) => ({
    being: {
      status: '思考中',
      execution: {
        messageId: 'm',
        turnId: 't',
        calls: 1,
        detail,
        truncated,
        recent: [{ id: '1', name: '读取文件', status: '执行中' }],
      },
    },
  })
  const ui = live<MessageContext>(context, (props) => <Column>{render(props, 'before')}</Column>)
  ui.set({ data: data('检查', false) })
  await see('检查')
  await see('读取文件')
  await see('工具调用 1 次')
  ui.set({ status: 'waiting', data: data('尾部', true) })
  await see('…尾部')
  ui.set({ messageId: 'other' })
  await gone('读取文件')
  ui.set({ messageId: 'm', turnId: 'other' })
  await gone('读取文件')
  ui.set({ turnId: 't', senderId: 'self' })
  await gone('读取文件')
  ui.set({ senderId: 'a', data: data('', false) })
  await see('读取文件')
  ui.set({ status: 'completed' })
  await gone('读取文件')
  await absent('button', '查看执行过程')
})
