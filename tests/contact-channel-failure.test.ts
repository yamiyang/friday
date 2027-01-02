import { randomUUID } from 'node:crypto'
import { afterEach, expect, test } from 'vitest'
import { createIdentity } from '../packages/core/src/index'
import { contactChannel, type ChannelState } from '../server/contact-channel'

const clean: (() => unknown)[] = []
afterEach(async () => {
  while (clean.length) await clean.pop()!()
})
function memoryState(): ChannelState {
  const seen = new Set<string>()
  return {
    since: () => 0,
    has: (id) => seen.has(id),
    add: (id) => void seen.add(id),
  }
}
const request = (text: string, method = 'SendStreamingMessage') =>
  JSON.stringify({
    jsonrpc: '2.0',
    id: 7,
    method,
    params: {
      message: {
        messageId: randomUUID(),
        contextId: 'ctx',
        role: 'ROLE_USER',
        parts: [{ text }],
      },
    },
  })
const event = (result: object) => JSON.stringify({ jsonrpc: '2.0', id: 7, result })
const task = (state: string, id = 'task-1') => ({
  id,
  contextId: 'ctx',
  status: { state },
})

test('contact-channel annotates empty target failures, missing final states and channel errors', async () => {
  // Use a real relay and real mailboxes without a Chat HTTP server.
  const relayModule = await import('../apps/relay/src/index')
  const store = new relayModule.SqliteEventStore(':memory:')
  const relay = await relayModule.startRelay({ host: '127.0.0.1', port: 0, store })
  clean.push(() => store.close())
  clean.push(() => relay.close())
  const url = relay.url + '/relay'
  const sender = createIdentity().identity
  const target = createIdentity().identity
  const kind = (id: string) => (id === sender.pubkey || id === target.pubkey ? ('agent' as const) : undefined)
  const targetChannel = contactChannel({
    name: 'chat',
    identity: target,
    relay: url,
    kind,
    state: memoryState(),
  })
  targetChannel.start({
    async receive(_contact: string, body: string) {
      const request = JSON.parse(body) as { method: string; params: { message: { parts: { text: string }[] } } }
      const text = request.params.message.parts[0]!.text
      if (text === 'unary-error') return JSON.stringify({ jsonrpc: '2.0', id: 7, error: { code: -1, message: 'NO' } })
      if (text === 'throw-error') throw Error('MISSING_PROVIDER')
      if (text === 'throw-string') throw 'OFFLINE'
      if (request.method === 'GetTask') {
        if (text === 'failed-empty') return event({ task: { ...task('TASK_STATE_FAILED'), status: { state: 'TASK_STATE_FAILED' } } })
        if (text === 'failed-message') return event({ task: { ...task('TASK_STATE_FAILED'), status: { state: 'TASK_STATE_FAILED', message: { parts: [] } } } })
        if (text === 'failed-no-parts') return event({ task: { ...task('TASK_STATE_FAILED'), status: { state: 'TASK_STATE_FAILED', message: {} } } })
        if (text === 'failed-text') return event({ task: { ...task('TASK_STATE_FAILED'), status: { state: 'TASK_STATE_FAILED', message: { parts: [{ text: 'FAILED: KEEP' }] } } } })
        return event({ task: task('TASK_STATE_COMPLETED') })
      }
      if (text === 'failed-empty' || text === 'failed-message' || text === 'failed-no-parts')
        return (async function* () {
          yield event({ task: task('TASK_STATE_WORKING') })
          if (text === 'failed-empty')
            yield event({ statusUpdate: { taskId: 'task-1', contextId: 'ctx', status: { state: 'TASK_STATE_FAILED' } } })
          if (text === 'failed-message')
            yield event({ statusUpdate: { taskId: 'task-1', contextId: 'ctx', status: { state: 'TASK_STATE_FAILED', message: { parts: [] } } } })
          if (text === 'failed-no-parts')
            yield event({ statusUpdate: { taskId: 'task-1', contextId: 'ctx', status: { state: 'TASK_STATE_FAILED', message: {} } } })
        })()
      if (text === 'failed-text')
        return (async function* () {
          yield event({ task: task('TASK_STATE_WORKING') })
          yield event({ statusUpdate: { taskId: 'task-1', contextId: 'ctx', status: { state: 'TASK_STATE_FAILED', message: { parts: [{ text: 'FAILED: KEEP' }] } } } })
        })()
      if (text === 'completed')
        return (async function* () {
          yield event({ task: task('TASK_STATE_WORKING') })
          yield event({ statusUpdate: { taskId: 'task-1', contextId: 'ctx', status: { state: 'TASK_STATE_COMPLETED' } } })
        })()
      if (text === 'direct')
        return (async function* () {
          yield event({ message: { messageId: 'm', role: 'ROLE_AGENT', parts: [{ text: 'direct' }] } })
        })()
      if (text === 'submitted-only')
        return (async function* () {
          yield event({ task: task('TASK_STATE_SUBMITTED') })
          yield event({})
        })()
      return (async function* () {
        yield event({ task: task('TASK_STATE_WORKING') })
        yield event({})
      })()
    },
  } as never)
  const senderChannel = contactChannel({
    name: 'chat',
    identity: sender,
    relay: url,
    kind,
    state: memoryState(),
  })
  senderChannel.start({ receive: async () => { throw Error('unused') } } as never)
  const call = async (text: string, method?: string) => {
    const out: string[] = []
    for await (const reply of senderChannel.call(target.pubkey, request(text, method), AbortSignal.timeout(5000), 'agent'))
      out.push(reply)
    return out.join('\n')
  }
  const failedEmpty = await call('failed-empty')
  expect(failedEmpty).toContain('TASK_STATE_FAILED')
  expect(failedEmpty).toContain('TARGET_FAILED: 对方 Being 处理失败（未返回原因）')
  expect(await call('failed-message')).toContain('TARGET_FAILED: 对方 Being 处理失败（未返回原因）')
  expect(await call('failed-no-parts')).toContain('TARGET_FAILED: 对方 Being 处理失败（未返回原因）')
  expect(await call('failed-text')).toContain('FAILED: KEEP')
  expect(await call('completed')).toContain('TASK_STATE_COMPLETED')
  expect(await call('completed')).not.toContain('TARGET_FAILED')
  expect(await call('direct')).toContain('direct')
  const working = await call('working-only')
  expect(working).toContain('TASK_STATE_WORKING')
  expect(working).not.toContain('TARGET_FAILED')
  const missing = await call('submitted-only')
  expect(missing).toContain('TARGET_FAILED: 目标 Being 未返回最终状态')
  const streamError = await call('throw-error')
  expect(streamError).toContain('CHANNEL_ERROR: MISSING_PROVIDER')
  expect(await call('throw-string')).toContain('CHANNEL_ERROR: OFFLINE')
  const unary = await call('failed-empty', 'GetTask')
  expect(unary).toContain('TARGET_FAILED: 对方 Being 处理失败（未返回原因）')
  expect(await call('failed-message', 'GetTask')).toContain('TARGET_FAILED: 对方 Being 处理失败（未返回原因）')
  expect(await call('failed-no-parts', 'GetTask')).toContain('TARGET_FAILED: 对方 Being 处理失败（未返回原因）')
  expect(await call('failed-text', 'GetTask')).toContain('FAILED: KEEP')
  expect(await call('completed', 'GetTask')).not.toContain('TARGET_FAILED')
  const unaryError = await call('throw-error', 'GetTask')
  expect(unaryError).toContain('OUTCOME_UNKNOWN:')
  expect(unaryError).toContain('CHANNEL_ERROR: MISSING_PROVIDER')
  expect(unaryError).toContain('TASK_STATE_FAILED')
  const unaryRefused = await call('unary-error', 'GetTask')
  expect(unaryRefused).toContain('OUTCOME_UNKNOWN:')
  expect(unaryRefused).toContain('NO')
})
