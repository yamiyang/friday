import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { Answer } from '../../src/conversation/Thread'
import { beginTurn, type Approval } from '../../src/conversation/timeline'
import { absent, announced, click, close, gone, see, shown } from './canvas'
import { live } from './fixture'
import type { ChatMessage } from '@friday/schema'

const message = beginTurn('s', 'a', 'help').answer
function view(approval?: Approval, stop?: () => void) {
  const vote = vi.fn<(id: string, allow: boolean) => Promise<void>>().mockResolvedValue()
  const reuse = vi.fn()
  const memory = new Map()
  const ui = live<{ message: ChatMessage; approval?: Approval }>({ message, approval }, (props) => (
    <Answer {...props} memory={memory} vote={vote} reuse={reuse} stop={stop} />
  ))
  return {
    vote,
    reuse,
    update: (patch: Partial<ChatMessage>) =>
      ui.set({ approval: undefined, message: { ...message, ...patch } }),
  }
}
afterEach(() => {
  close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
it('keeps permission controls available independently of all optional cards', async () => {
  const { vote, update } = view({
    id: 'call',
    name: 'write',
    args: { path: 'a' },
    note: 'Leaves the workspace',
  })
  await see('Leaves the workspace')
  vote.mockRejectedValueOnce(Error('offline'))
  await click('允许一次')
  await see('授权失败，请重试')
  expect(announced()).toBe('授权失败，请重试')
  await click('允许一次')
  expect(vote).toHaveBeenCalledWith('call', true)
  await shown('button', /已允许$/)
  update({ status: 'completed', content: '**Done** now' })
  await see('Done now')
  await gone('Leaves the workspace')
})
it('locks the decision after one vote and accepts the host recovery action', async () => {
  const { vote, update, reuse } = view({ id: 'call', title: '内省', name: 'test', args: {} })
  const deny = (await shown('button', '拒绝')).element() as HTMLButtonElement
  deny.click()
  deny.click()
  expect(vote).toHaveBeenCalledExactlyOnceWith('call', false)
  await shown('button', /已拒绝$/)
  update({ status: 'failed', error: 'UNKNOWN', errorText: 'check progress', resume: 'continue' })
  await click('继续任务')
  expect(reuse).toHaveBeenCalledWith('continue')
  update({ status: 'failed', error: 'UNKNOWN', errorText: 'try', retry: true })
  await click('重试')
  expect(reuse).toHaveBeenLastCalledWith(undefined)
  update({ status: 'failed', error: 'INTERRUPTED' })
  await see(/操作可能已执行/)
  await absent('button', '重试')
})
it.each([true, false])('offers cancellation when available: %s', async (enabled) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  const stop = vi.fn()
  const { update } = view(undefined, enabled ? stop : undefined)
  await see('等待模型响应…')
  const waiting = page.getByText('等待模型响应…', { exact: true }).element().getBoundingClientRect()
  expect(waiting.top).toBeLessThan(4)
  vi.advanceTimersByTime(10000)
  await see('已等待 10 秒')
  if (enabled) {
    await click('停止等待')
    expect(stop).toHaveBeenCalledOnce()
  } else await absent('button', '停止等待')
  update({ content: 'final', status: 'completed' })
  await gone('等待模型响应…')
  await expect.poll(() => vi.getTimerCount()).toBe(0)
})
