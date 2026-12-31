import { expect, test, vi } from 'vitest'
import { RESUME_TASK_MESSAGE } from '../packages/schema/src/index'
import { recovery, resumeTurn } from '../server/agent-host/resume-turn'

test('a continuation cannot authorise replay of earlier side effects', () => {
  const response = { ...failure('PROVIDER_RESPONSE'), retry: true as const }
  expect(recovery(response, true)).toEqual({
    ...failure(response.code),
    resume: RESUME_TASK_MESSAGE,
  })
  expect(recovery(response, false)).toEqual(response)
  expect(recovery(failure(response.code), false)).toHaveProperty('resume')
  expect(recovery(failure('DENIED'), true)).not.toHaveProperty('resume')
})

const done = { type: 'done' as const, steps: 1, used: 2, output: 'ok' }
const failure = (code: string) => ({ type: 'error' as const, code, text: 'failed ' + code })
const notice = { type: 'system' as const, text: '模型服务暂时异常，正在自动继续任务…' }

test('returns a completed reply without a notice', async () => {
  const send = vi.fn().mockResolvedValue(done)
  const emit = vi.fn()
  const signal = new AbortController().signal
  expect(await resumeTurn(send, 'task', emit, signal)).toEqual(done)
  expect(send).toHaveBeenCalledWith('task', signal)
  expect(emit).not.toHaveBeenCalled()
})

test('continues the task after a recoverable model failure', async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(failure('PROVIDER_RESPONSE'))
    .mockResolvedValueOnce(done)
  const emit = vi.fn()
  const signal = new AbortController().signal
  expect(await resumeTurn(send, 'task', emit, signal, { attempts: 1, delayMs: 0 })).toEqual(done)
  expect(send.mock.calls.map(([message]) => message)).toEqual(['task', RESUME_TASK_MESSAGE])
  expect(emit).toHaveBeenCalledExactlyOnceWith(notice)
})

test.each(['PROVIDER_AUTH', 'PROVIDER_REQUEST', 'BEING_BUDGET', 'RUN_FAILED'])(
  'returns a %s failure without another turn',
  async (code) => {
    const send = vi.fn().mockResolvedValue(failure(code))
    const emit = vi.fn()
    const signal = new AbortController().signal
    expect(await resumeTurn(send, 'task', emit, signal, { attempts: 2, delayMs: 0 })).toEqual(
      failure(code),
    )
    expect(send).toHaveBeenCalledOnce()
    expect(emit).not.toHaveBeenCalled()
  },
)

test('returns the last failure once the automatic continuations are used up', async () => {
  const send = vi.fn().mockResolvedValue(failure('PROVIDER_NETWORK'))
  const emit = vi.fn()
  const signal = new AbortController().signal
  expect(await resumeTurn(send, 'task', emit, signal, { attempts: 2, delayMs: 0 })).toEqual(
    failure('PROVIDER_NETWORK'),
  )
  expect(send.mock.calls.map(([message]) => message)).toEqual([
    'task',
    RESUME_TASK_MESSAGE,
    RESUME_TASK_MESSAGE,
  ])
  expect(emit.mock.calls.map(([event]) => event)).toEqual([notice, notice])
})

test('does not continue a turn that was cancelled', async () => {
  const controller = new AbortController()
  controller.abort()
  const send = vi.fn().mockResolvedValue(failure('PROVIDER_TIMEOUT'))
  const emit = vi.fn()
  expect(
    await resumeTurn(send, 'task', emit, controller.signal, { attempts: 1, delayMs: 0 }),
  ).toEqual(failure('PROVIDER_TIMEOUT'))
  expect(send).toHaveBeenCalledOnce()
  expect(emit).not.toHaveBeenCalled()
})

test('stops before the next turn when the wait is cancelled', async () => {
  const controller = new AbortController()
  const send = vi.fn().mockResolvedValue(failure('PROVIDER_TIMEOUT'))
  const emit = vi.fn()
  setTimeout(() => controller.abort(), 5)
  expect(
    await resumeTurn(send, 'task', emit, controller.signal, { attempts: 1, delayMs: 100 }),
  ).toEqual(failure('PROVIDER_TIMEOUT'))
  expect(send).toHaveBeenCalledOnce()
  expect(emit).toHaveBeenCalledExactlyOnceWith(notice)
})
