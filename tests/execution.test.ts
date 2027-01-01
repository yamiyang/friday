import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi, onTestFinished } from 'vitest'
import { openAgentStore } from '../server/agent-store'
import { executionTrace } from '../server/agent-host/execution-trace'
import { liveProjection } from '../server/cards/live'
import { redactor } from '../apps/bridge/src/recording'
const ids = { turnId: randomUUID(), userId: randomUUID(), messageId: randomUUID(), createdAt: 42 }
const redact = redactor('secret-value', 'private-token')
const call = { id: 'call', name: 'read', args: { file: 'secret-value' } }
test('a turn without an API key redacts only the browser token and keeps its text', () => {
  expect(redactor('', 'private-token')('kept text private-token')).toBe('kept text [redacted]')
})
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'execution-'))
  const store = openAgentStore(root)
  const { owner, codec } = store.browser(randomUUID())
  const path = join(root, 'execution.sqlite')
  const trace = executionTrace(path)
  onTestFinished(() => {
    trace.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    root,
    path,
    trace,
    scope: { owner, codec, agent: 'default', session: randomUUID(), turnId: ids.turnId },
  }
}
test('the host keeps encrypted, redacted, bounded trace pages independently of Chat', () => {
  const { scope, trace, path } = setup()
  const log = trace.start(scope, redact)
  log.run()
  log.event({ type: 'reasoning', text: 'secret-' })
  log.event({ type: 'reasoning', text: 'value' })
  log.event({ type: 'system', text: 'x'.repeat(35000) })
  log.event({ type: 'approval', ...call, title: 'access' })
  log.event({ type: 'tool', ...call })
  log.event({ type: 'result', ...call, result: 'y'.repeat(41000), failed: true })
  for (let i = 0; i < 25; i++) log.event({ type: 'thinking' })
  log.finish({ type: 'done', output: 'answer', used: 3, steps: 2 })
  const first = trace.read(scope, 0)!
  expect(first.items).toHaveLength(24)
  expect(first.incomplete).toBe(true)
  expect(JSON.stringify(first)).not.toContain('secret-value')
  expect(first.items[1]!.detail).toBe('[redacted]')
  expect(trace.read(scope, first.next!)!.items.at(-1)!.title).toBe('执行完成')
  expect(trace.read({ ...scope, owner: 'other' }, 0)).toBeUndefined()
  expect(readFileSync(path).includes('执行完成')).toBe(false)
  trace.remove(scope.owner, scope.agent, scope.session)
  expect(trace.read(scope, 0)).toBeUndefined()
})
test.each(['invalid', 'link'])('a failed trace write cannot stop execution: %s', (mode) => {
  const { scope, trace, path, root } = setup()
  if (mode === 'link') symlinkSync(join(root, 'agent.db'), path)
  else writeFileSync(path, 'not a database')
  expect(() => trace.start(scope, redact).run()).not.toThrow()
  expect(() => trace.read(scope, 0)).toThrow()
})
test('the live card shows a short sanitized description, not the complete argument payload', () => {
  const push = vi.fn()
  const live = liveProjection(ids, redact, push)
  const preview = (args: Record<string, string>) => {
    live.event({ type: 'tool', id: 'id', name: 'sandbox.exec', args })
    return push.mock.calls.at(-1)![0].recent[0].preview
  }
  expect(preview({ command: 'git status\n  --short' })).toBe('git status --short')
  expect(preview({ path: 'src/main.ts', content: 'private file body' })).toBe('src/main.ts')
  expect(preview({ query: 'secret-value private-token' })).toBe('[redacted] [redacted]')
  expect(
    preview({ command: 'curl -H "Authorization: Bearer not-for-display" example.org' }),
  ).not.toContain('not-for-display')
  expect(preview({ password: 'private', key: 'private' })).toBeUndefined()
  expect(preview({ pattern: '*.tsx' })).toBe('*.tsx')
  expect(preview({})).toBeUndefined()
  expect(preview({ command: 'x'.repeat(500) })).toMatch(/^x{119}…$/)
})

test('coalesces live deltas, limits the tail and tools, flushes status immediately and cancels timers', () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const push = vi.fn()
  const live = liveProjection(ids, redact, push)
  live.event({ type: 'reasoning', text: 'a'.repeat(3000) })
  live.event({ type: 'reasoning', text: 'secret-value' })
  expect(push).not.toHaveBeenCalled()
  vi.advanceTimersByTime(200)
  expect(push.mock.calls[0]![0]).toMatchObject({
    revision: 1,
    truncated: true,
    detail: expect.stringContaining('[redacted]'),
  })
  expect(push.mock.calls[0]![0].detail.length).toBeLessThanOrEqual(2000)
  for (let i = 0; i < 7; i++) live.event({ type: 'tool', ...call, id: String(i) })
  live.event({ type: 'approval', ...call, title: 'check' })
  live.event({ type: 'tool', ...call })
  live.event({ type: 'result', ...call, result: 'private' })
  live.event({ type: 'result', ...call, result: 'private', failed: true })
  const state = push.mock.calls.at(-1)![0]
  expect(state.recent).toHaveLength(5)
  expect(state.calls).toBe(8)
  expect(state.recent.at(-1).status).toBe('失败')
  expect(JSON.stringify(state)).not.toContain('private')
  live.event({ type: 'system', text: 'status' })
  live.close()
  expect(vi.getTimerCount()).toBe(0)
})
