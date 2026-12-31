import { describe, expect, it } from 'vitest'
import { beginTurn, progress } from '../src/timeline'

describe('Agent timeline', () => {
  it('groups adjacent chunks in order, matches results by call id and preserves usage', () => {
    let turn = beginTurn('hi')
    turn = progress(turn, { type: 'thinking' })
    for (const text of ['look', ' up']) turn = progress(turn, { type: 'reasoning', text })
    const a = { id: 'a', name: 'write', args: { path: 'x' } }
    const b = { id: 'b', name: 'read', args: { path: 'y' } }
    turn = progress(turn, { type: 'tool', ...a })
    turn = progress(turn, { type: 'tool', ...b })
    turn = progress(turn, { type: 'approval', ...a })
    expect(turn.parts[1]).toMatchObject({ status: 'approval' })
    turn = progress(turn, { type: 'result', ...b, result: 'READ', failed: true })
    turn = progress(turn, { type: 'result', ...a, result: 'OK' })
    turn = progress(turn, { type: 'thinking' })
    for (const text of ['go', 'od']) turn = progress(turn, { type: 'text', text })
    turn = progress(turn, { type: 'done', used: 42, steps: 2 })
    expect(turn).toMatchObject({
      message: 'hi',
      usage: { used: 42, steps: 2 },
      parts: [
        { type: 'reasoning', text: 'look up' },
        { type: 'tool', ...a, status: 'done', result: 'OK' },
        { type: 'tool', ...b, status: 'done', result: 'READ', failed: true },
        { type: 'text', text: 'good' },
      ],
    })
  })
  it('shows standalone approval, result, and a terminal failure', () => {
    let turn = progress(beginTurn('hi'), { type: 'approval', id: '1', name: 'create', args: {} })
    turn = progress(turn, { type: 'result', id: '2', name: 'list', result: 'x' })
    turn = progress(turn, { type: 'error', code: 'DENIED' })
    expect(turn).toMatchObject({
      error: 'DENIED',
      parts: [{ status: 'approval' }, { status: 'done', args: {} }],
    })
  })
})

it('keeps the waiting indicator until actual content arrives and preserves leading whitespace', () => {
  let turn = beginTurn('hello')
  turn = progress(turn, { type: 'text', text: ' ' })
  expect(turn.thinking).toBe(true)
  turn = progress(turn, { type: 'text', text: 'hello' })
  expect(turn.thinking).toBe(false)
  turn = progress(turn, { type: 'text', text: ' ' })
  expect(turn.thinking).toBe(false)
  expect(turn.parts).toEqual([{ type: 'text', text: ' hello ' }])
})

it('shows compaction until the model starts, answers or fails', () => {
  const turn = progress(beginTurn('hello'), { type: 'compacting' })
  expect(turn).toMatchObject({ thinking: 'compacting', parts: [] })
  expect(progress(turn, { type: 'thinking' }).thinking).toBe(true)
  expect(progress(turn, { type: 'text', text: 'hello' }).thinking).toBe(false)
  expect(progress(turn, { type: 'error', code: 'CONTEXT_LIMIT' }).thinking).toBe(false)
})
