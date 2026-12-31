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

it('keeps system messages apart from the answer and still waits after one', () => {
  let turn = beginTurn('hello')
  for (const text of ['Condensing', '…']) turn = progress(turn, { type: 'system', text })
  expect(turn.thinking).toBe(true)
  turn = progress(turn, { type: 'text', text: 'Hi' })
  expect(turn.thinking).toBe(false)
  expect(turn.parts).toEqual([
    { type: 'system', text: 'Condensing…' },
    { type: 'text', text: 'Hi' },
  ])
})

it('keeps the title of a call through its result, and the explanation of a failure', () => {
  const call = { id: 'a', name: 'look', args: {} }
  let turn = progress(beginTurn('hi'), { type: 'tool', ...call, title: 'Look' })
  turn = progress(turn, { type: 'approval', ...call, note: 'Careful' })
  expect(turn.parts[0]).toMatchObject({ title: 'Look', note: 'Careful' })
  turn = progress(turn, { type: 'result', id: 'a', name: 'look', result: 'ok' })
  expect(turn.parts[0]).toMatchObject({ title: 'Look', status: 'done' })
  turn = progress(turn, { type: 'error', code: 'X', text: 'Try later.', retry: true })
  expect(turn).toMatchObject({ error: 'X', errorText: 'Try later.', retry: true })
})
