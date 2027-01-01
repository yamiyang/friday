import { expect, it } from 'vitest'
import { beginTurn, progress } from '../src/conversation/timeline'

it('adopts stable message ids and replaces drafts with the definitive answer without recording execution events', () => {
  const ids = { turnId: 't', userId: 'u', messageId: 'm', createdAt: 24 }
  let turn = progress(beginTurn('s', 'a', 'question'), { type: 'start', ...ids })
  expect(turn.user).toMatchObject({ id: 'u', turnId: 't', content: 'question', senderId: 'self' })
  for (const type of ['reasoning', 'system'] as const)
    expect(progress(turn, { type, text: 'not an answer' })).toBe(turn)
  turn = progress(turn, { type: 'text', text: 'draft' })
  expect(turn.answer.content).toBe('draft')
  turn = progress(turn, { type: 'reset' })
  expect(turn.answer.content).toBe('')
  turn = progress(turn, { type: 'approval', args: {}, name: 'write', id: 'x' })
  expect(turn.approval?.id).toBe('x')
  turn = progress(turn, { type: 'tool', args: {}, name: 'write', id: 'x' })
  expect(turn.approval).toBeUndefined()
  turn = progress(turn, { type: 'text', text: 'partial' })
  const done = progress(turn, { type: 'done', output: 'final' })
  expect(done.answer).toEqual({
    id: 'm',
    sessionId: 's',
    turnId: 't',
    senderId: 'a',
    content: 'final',
    status: 'completed',
    createdAt: 24,
  })
  expect(progress(turn, { type: 'done', used: 2, steps: 1 }).answer.content).toBe('partial')
  expect(progress(turn, { type: 'error', code: 'STOP' }).answer).toMatchObject({
    status: 'stopped',
    errorText: expect.stringContaining('操作可能已执行'),
  })
  expect(
    progress(turn, { type: 'error', code: 'UNAVAILABLE', text: 'wait', resume: 'continue' }).answer,
  ).toMatchObject({ status: 'failed', resume: 'continue', errorText: 'wait' })
  expect(
    progress(beginTurn('s', 'a', 'q'), { type: 'error', code: 'BAD', retry: true }).answer.retry,
  ).toBe(true)
})

it('keeps image parts on the user message through start events', () => {
  const part = {
    type: 'x-image' as const,
    id: '11111111-1111-4111-8111-111111111111',
    key: 'a'.repeat(43),
    iv: 'b'.repeat(16),
    mime: 'image/png' as const,
    width: 10,
    height: 20,
  }
  const ids = { turnId: 't', userId: 'u', messageId: 'm', createdAt: 24 }
  const turn = beginTurn('s', 'a', '[图片]', undefined, [part])
  expect(turn.user.parts).toEqual([part])
  expect(progress(turn, { type: 'start', ...ids }).user.parts).toEqual([part])
})
