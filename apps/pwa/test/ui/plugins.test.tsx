import { Column } from '@kinyo/ui'
import { page } from 'vitest/browser'
import { Txt } from '../../src/components/ui'
import { afterEach, expect, it, vi } from 'vitest'
import {
  messageRegistry,
  type MessageContext,
  type MessagePlugin,
} from '../../src/cards/host/message'
import active from '../../src/cards/plugins/execution-live'
import history from '../../src/cards/plugins/execution-history'
import { live } from './fixture'
import { close, gone, see, absent, canvasOf } from './canvas'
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
    messageRegistry([history])({ ...context, status: 'completed' }, 'header', [history.id]),
  ).toEqual([])
  expect(
    messageRegistry([history])({ ...context, status: 'completed' }, 'header', ['unrelated']),
  ).toHaveLength(1)
  expect(() => messageRegistry([broken, broken])).toThrow('Duplicate')
  expect(messageRegistry([])(context, 'before')).toEqual([])
  expect(
    messageRegistry([broken, history])({ ...context, status: 'completed' }, 'header'),
  ).toHaveLength(1)
  expect(messageRegistry([broken])({ ...context, status: 'completed' }, 'before')).toEqual([])
  expect(
    messageRegistry([{ ...broken, slot: 'message.after', render: () => <Column /> }])(
      context,
      'after',
    ),
  ).toHaveLength(1)
})
it('keeps the title and the next message in place across tool and text updates', async () => {
  const render = messageRegistry([active])
  const snapshot = (status: string, detail: string) => ({
    being: {
      status,
      execution: { turnId: 't', messageId: 'm', calls: 0, recent: [], detail, truncated: false },
    },
  })
  const ui = live<MessageContext>({ ...context, data: snapshot('思考中', '开始') }, (props) => (
    <Column width={360}>
      {render(props, 'before')}
      <Txt>下一条消息</Txt>
    </Column>
  ))
  await see('开始')
  const top = (text: string) =>
    page.getByText(text, { exact: true }).element().getBoundingClientRect().top
  const next = top('下一条消息')
  expect(top('执行中')).toBeLessThan(10)
  expect(top('开始') - top('执行中')).toBeLessThanOrEqual(22)
  ui.set({ data: snapshot('使用工具', '开始' + '检查'.repeat(150)) })
  await see('开始' + '检查'.repeat(150))
  expect(top('下一条消息')).toBe(next)
  await see('执行中')
  await gone('使用工具')
  ui.set({ data: snapshot('回复中', '') })
  await gone('回复中')
  expect(top('下一条消息')).toBe(next)
})

it.each([false, true])(
  'follows the tail, but lets the reader scroll back (reduced motion: %s)',
  async (reduced) => {
    const original = window.matchMedia.bind(window)
    const query = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation((value) =>
        original(value.includes('reduced-motion') ? (reduced ? 'all' : 'not all') : value),
      )
    const render = messageRegistry([active])
    const data = (detail: string) => ({
      being: {
        execution: {
          turnId: 't',
          messageId: 'm',
          calls: 1,
          recent: [{ id: 'x', name: '首个工具', status: '已完成' }],
          detail,
          truncated: false,
        },
      },
    })
    const ui = live<MessageContext>({ ...context, data: data('') }, (props) => (
      <Column width={360}>{render(props, 'before')}</Column>
    ))
    await see('首个工具')
    query.mockRestore()
    const scroll = (deltaY: number) =>
      canvasOf('stage').dispatchEvent(
        new WheelEvent('wheel', {
          clientX: 80,
          clientY: 100,
          deltaY,
          bubbles: true,
          cancelable: true,
        }),
      )
    const detail = '一段执行详情。'.repeat(50)
    ui.set({ data: data(detail) })
    await see(detail)
    await gone('首个工具')
    scroll(-5000)
    await see('首个工具')
    ui.set({ data: data(detail + '更多') })
    await see(detail + '更多')
    await see('首个工具')
    scroll(5000)
    await gone('首个工具')
    ui.set({ data: data(detail + '更多文字') })
    await see(detail + '更多文字')
  },
)

it('keeps following when old rows roll out of the card', async () => {
  const render = messageRegistry([active])
  const batch = (n: number) => ({
    being: {
      execution: {
        turnId: 't',
        messageId: 'm',
        calls: n,
        detail: '',
        truncated: false,
        recent: Array.from({ length: 5 }, (_, i) => ({
          id: String(n + i),
          name: `工具 ${n + i}`,
          status: '已完成',
        })),
      },
    },
  })
  const ui = live<MessageContext>({ ...context, data: batch(0) }, (props) => (
    <Column width={360}>{render(props, 'before')}</Column>
  ))
  await see('工具 4')
  for (const n of [5, 10, 15]) {
    ui.set({ data: batch(n) })
    await see(`工具 ${n + 4}`)
  }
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
        recent: [{ id: '1', name: '读取文件', status: '执行中', preview: 'src/main.ts' }],
      },
    },
  })
  const ui = live<MessageContext>(context, (props) => <Column>{render(props, 'before')}</Column>)
  ui.set({ data: data('检查', false) })
  await see('检查')
  await see('读取文件')
  await see('src/main.ts')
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
