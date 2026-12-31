import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RESUME_TASK_MESSAGE } from '@friday/schema'
import type { Tool, Turn } from '../../src/timeline'
import { absent, announced, click, close, gone, see, shown } from './canvas'
import { AgentTurn, live } from './fixture'

const turn: Turn = { createdAt: 1234, message: 'help', parts: [], thinking: false }
const tool: Tool = {
  type: 'tool',
  id: 'call',
  name: 'fs.write',
  args: { path: 'a.txt' },
  status: 'approval',
}
function view(first: Partial<Turn> = {}, stop?: () => void) {
  const vote = vi.fn<(id: string, allow: boolean) => Promise<void>>().mockResolvedValue()
  const reuse = vi.fn()
  const ui = live<{ turn: Turn }>({ turn: { ...turn, ...first } }, (props) => (
    <AgentTurn {...props} vote={vote} reuse={reuse} stop={stop} />
  ))
  return { vote, reuse, update: (next: Partial<Turn>) => ui.set({ turn: { ...turn, ...next } }) }
}
let clipboard: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
})
afterEach(() => {
  close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('opens live reasoning, folds it when the answer starts and keeps a manual toggle', async () => {
  const { update } = view({ thinking: true })
  await see('等待模型响应…')
  const reasoning = { type: 'reasoning', text: 'Checking' } as const
  update({ parts: [reasoning] })
  await see('Checking')
  await gone('等待模型响应…')
  const answer = { type: 'text', text: '**Done** now' } as const
  update({ parts: [reasoning, answer] })
  await gone('Checking')
  await see('Done now')
  await click('展开思考过程')
  await see('Checking')
  update({ parts: [reasoning, answer], usage: { steps: 2, used: 15 } })
  await see('2 步 · 15 tokens')
  await see('Checking')
  await click('收起思考过程')
  await gone('Checking')
})

it('asks again after a failed approval and shows results, including empty output', async () => {
  const { vote, update } = view({ parts: [{ ...tool, status: 'running' }] })
  await shown('button', /，执行中$/)
  update({ parts: [tool] })
  await shown('button', /，需要授权$/)
  vote.mockRejectedValueOnce(new Error('disconnected'))
  await click('允许一次')
  expect(vote).toHaveBeenCalledWith('call', true)
  await see('授权失败，请重试')
  expect(announced()).toBe('授权失败，请重试')
  await click('允许一次')
  await shown('button', /，已允许$/)
  await gone('授权失败，请重试')
  const stringify = vi.spyOn(JSON, 'stringify')
  update({ parts: [{ ...tool, status: 'done', result: '' }] })
  // A finished call closes, and its content is not even built.
  await shown('button', '展开fs.write，已完成')
  await gone('调用参数')
  await gone('（无输出）')
  expect(stringify).not.toHaveBeenCalledWith(tool.args, null, 2)
  await click('展开fs.write，已完成')
  await see('（无输出）')
  expect(stringify).toHaveBeenCalledWith(tool.args, null, 2)
  update({ parts: [{ ...tool, status: 'done', result: 'written' }] })
  await see('written')
  await shown('button', /，已完成$/)
  await click('复制')
  expect(clipboard).toHaveBeenCalledWith('written')
})

it('sends one vote for repeated clicks, locks it and lets the user retry the prompt', async () => {
  const { vote, reuse, update } = view({ parts: [tool] })
  const deny = (await shown('button', '拒绝')).element() as HTMLButtonElement
  deny.click()
  deny.click()
  expect(vote).toHaveBeenCalledExactlyOnceWith('call', false)
  await shown('button', /，已拒绝$/)
  await absent('button', '允许一次')
  update({ parts: [tool], error: 'DENIED', errorText: 'Declined by you', retry: true })
  await shown('button', /，已结束$/)
  await see('Declined by you')
  await click('重试')
  expect(reuse).toHaveBeenCalledWith('help')
  update({ error: 'unknown' })
  await see('连接中断，请检查 Being')
})

it('shows the note of the agent beside an approval', async () => {
  const { update } = view({ parts: [{ ...tool, note: 'Leaves the workspace' }] })
  await see('Leaves the workspace')
  await shown('button', '允许一次')
  update({ parts: [tool] })
  await gone('Leaves the workspace')
})

it('sets a system message apart from the answer around it', async () => {
  const text = 'Condensing older content…'
  const { update } = view({ thinking: true, parts: [{ type: 'system', text }] })
  await see(text)
  await see('等待模型响应…')
  update({
    parts: [
      { type: 'system', text },
      { type: 'text', text: '**Done** now' },
    ],
  })
  await see(text)
  await see('Done now')
})

it('offers to stop after ten seconds without a reply', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  const stop = vi.fn()
  const { update } = view({ thinking: true }, stop)
  await see('等待模型响应…')
  await absent('button', '停止等待')
  vi.advanceTimersByTime(10_000)
  await see('已等待 10 秒')
  await click('停止等待')
  expect(stop).toHaveBeenCalledOnce()
  update({ parts: [{ type: 'reasoning', text: 'step' }] })
  await absent('button', '停止等待')
  await expect.poll(() => vi.getTimerCount()).toBe(0)
})

it('only reports the wait when the turn cannot be stopped', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  view({ thinking: true })
  await see('等待模型响应…')
  vi.advanceTimersByTime(12_000)
  await see('已等待 12 秒')
  await absent('button', '停止等待')
})

it.each([
  ['INTERRUPTED', /回复中断/],
  ['STREAM_IDLE', /模型长时间未响应/],
] as const)('allows a manual retry after a plain %s', async (error, notice) => {
  const { reuse } = view({ error })
  await see(notice)
  await gone(/操作可能已执行/)
  expect(reuse).not.toHaveBeenCalled()
  await click('重试')
  expect(reuse).toHaveBeenCalledWith('help')
})

it.each(['INTERRUPTED', 'INTERRUPTED_TOOL', 'STREAM_IDLE_TOOL', 'STREAM_IDLE', 'TIMEOUT', 'STOP'])(
  'warns about possible side effects on %s and offers no rerun',
  async (error) => {
    view({ error, parts: error.endsWith('_TOOL') ? [] : [tool] })
    await see(/操作可能已执行/)
    await absent('button', '重试')
  },
)

it('uses the title the agent gives a tool and keeps its approval explicit', async () => {
  const look = { ...tool, title: '内省', args: {} }
  const { update } = view({ parts: [{ ...look, status: 'done', result: 'Well rested.' }] })
  await click('展开内省，已完成')
  await see('Well rested.')
  await gone('调用参数')
  update({ parts: [look] })
  await shown('button', /，需要授权$/)
})

it('trusts the agent on whether a failed turn can run again', async () => {
  const lookup: Tool = { ...tool, status: 'running' }
  const { update } = view({
    error: 'RUN_FAILED',
    errorText: 'Lookup failed.',
    retry: true,
    parts: [lookup],
  })
  await see('Lookup failed.')
  await shown('button', '重试')
  update({ error: 'RUN_FAILED', errorText: 'Check the result first.', parts: [lookup] })
  await see('Check the result first.')
  await gone(/操作可能已执行/)
  await absent('button', '重试')
  update({ error: 'RUN_FAILED', parts: [lookup] })
  await see(/操作可能已执行/)
  await absent('button', '重试')
})

it('offers to continue the task after a provider failure instead of replaying the prompt', async () => {
  const lookup: Tool = { ...tool, status: 'done', result: 'ok' }
  const failure = {
    error: 'PROVIDER_RESPONSE',
    errorText: '模型服务返回了无法解析的内容，请检查接口是否兼容 OpenAI 协议。',
    parts: [lookup],
  }
  const { reuse, update } = view(failure)
  await see(/模型服务返回了无法解析的内容/)
  await shown('button', '继续任务')
  await gone('重试')
  await click('继续任务')
  expect(reuse).toHaveBeenCalledWith(RESUME_TASK_MESSAGE)
  update({ ...failure, retry: true })
  await shown('button', '重试')
  await absent('button', '继续任务')
  await click('重试')
  expect(reuse).toHaveBeenLastCalledWith('help')
})

it('separates a failed call from a failed conversation', async () => {
  view({
    parts: [
      { ...tool, status: 'done', failed: true, result: 'CONFLICT' },
      { type: 'text', text: 'No change' },
    ],
    usage: { used: 3, steps: 2 },
  })
  await shown('button', '展开fs.write，调用失败')
  await gone('CONFLICT')
  await see('No change')
  await absent('button', /，已完成$/)
})

it('scrolls very long output in its own box', async () => {
  const result = Array.from({ length: 2400 }, (_, i) => 'line ' + i).join('\n')
  view({ parts: [{ ...tool, status: 'done', result }], usage: { used: 1, steps: 1 } })
  await click('展开fs.write，已完成')
  await see(/^line 0\s+line 1\s/)
  await gone(/line 2399$/)
})
