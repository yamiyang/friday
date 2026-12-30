import { test, expect, vi } from 'vitest'
import { learner } from '../server/auto-memory'
import { randomUUID } from 'node:crypto'

test('a rejected write during optional memory extraction leaves subsequent turns usable', async () => {
  const notes = {
    list: () => [],
    clear: vi.fn(),
    forget: vi.fn(),
    learn: vi.fn().mockImplementationOnce(() => {
      throw Error('disk full')
    }),
  }
  const transport = vi.fn<typeof fetch>().mockImplementation(async () =>
    Response.json({
      choices: [
        {
          message: { content: JSON.stringify({ key: 'hobby', text: '弹吉他' }) },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 1 },
    }),
  )
  const learning = learner(
    notes,
    { apiKey: randomUUID(), baseURL: 'https://provider.invalid/v1', model: 'mock' },
    transport,
  )
  learning.completed('我平常周末总会弹吉他', 3, randomUUID())
  await vi.waitFor(() => expect(notes.learn).toHaveBeenCalledOnce())
  learning.completed('我叫小蒙', 4, randomUUID())
  expect(notes.learn).toHaveBeenCalledTimes(2)
  expect(transport).toHaveBeenCalledTimes(1)
})

test('a successful reply stays successful even when learning from it fails locally', () => {
  const notes = {
    list: () => [],
    clear: vi.fn(),
    forget: vi.fn(),
    learn: vi.fn(() => {
      throw Error('note storage unavailable')
    }),
  }
  const transport = vi.fn<typeof fetch>()
  const learning = learner(notes, undefined, transport)
  expect(() => learning.completed('我叫安安', 42, randomUUID())).not.toThrow()
  expect(notes.learn).toHaveBeenCalledOnce()
  expect(transport).not.toHaveBeenCalled()
})
test('a spoken forget instruction invalidates pending memory work even in a different conversation', async () => {
  const notes = { list: () => [], clear: vi.fn(), forget: vi.fn(), learn: vi.fn() }
  const aborted = vi.fn()
  const transport = vi.fn<typeof fetch>().mockImplementation(
    async (_url, init) =>
      new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => {
          aborted()
          reject(Error('rejected'))
        })
      }),
  )
  const learning = learner(
    notes,
    { apiKey: randomUUID(), baseURL: 'https://provider.invalid/v1', model: 'mock' },
    transport,
  )
  learning.completed('我平时大家都称呼为小豪', 6, randomUUID())
  await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce())
  learning.completed('请忘记我的名字', 7, randomUUID())
  expect(aborted).toHaveBeenCalledOnce()
  expect(notes.learn).toHaveBeenCalledWith([{ key: 'name', text: '' }], 7)
})
