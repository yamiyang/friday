import { expect, test, vi } from 'vitest'
import { resilientTransport } from '../server/agent-host/model-transport'

test('passes a successful response through without retrying', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok'))
  const wrapped = resilientTransport(transport)
  const response = await wrapped('https://model.invalid/v1/chat/completions')
  expect(await response.text()).toBe('ok')
  expect(transport).toHaveBeenCalledOnce()
})

test('retries retryable statuses and network failures within the configured attempts', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('busy', { status: 503 }))
    .mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValueOnce(new Response('ok'))
  const wrapped = resilientTransport(transport, { attempts: 3, delayMs: 0 })
  const response = await wrapped('https://model.invalid/', {
    signal: new AbortController().signal,
  })
  expect(response.status).toBe(200)
  expect(transport).toHaveBeenCalledTimes(3)
})

test('returns other statuses without retrying', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 400 }))
  const wrapped = resilientTransport(transport, { attempts: 3, delayMs: 0 })
  expect((await wrapped('https://model.invalid/')).status).toBe(400)
  expect(transport).toHaveBeenCalledOnce()
})

test('returns the final retryable response when attempts run out', async () => {
  const response = { status: 502, body: null } as unknown as Response
  const transport = vi.fn<typeof fetch>().mockResolvedValue(response)
  const wrapped = resilientTransport(transport, { attempts: 2, delayMs: 0 })
  expect(await wrapped('https://model.invalid/')).toBe(response)
  expect(transport).toHaveBeenCalledTimes(2)
})

test('keeps retrying when releasing an unused response body fails', async () => {
  const broken = {
    status: 500,
    body: { cancel: () => Promise.reject(Error('closed')) },
  } as unknown as Response
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(broken)
    .mockResolvedValueOnce(new Response('ok'))
  const wrapped = resilientTransport(transport, { attempts: 2, delayMs: 0 })
  expect((await wrapped('https://model.invalid/')).status).toBe(200)
  expect(transport).toHaveBeenCalledTimes(2)
})

test('rethrows the last network failure after the attempts run out', async () => {
  const error = new TypeError('down')
  const transport = vi.fn<typeof fetch>().mockRejectedValue(error)
  const wrapped = resilientTransport(transport, { attempts: 2, delayMs: 0 })
  await expect(wrapped('https://model.invalid/')).rejects.toBe(error)
  expect(transport).toHaveBeenCalledTimes(2)
})

test('does not retry once the caller has cancelled', async () => {
  const aborted = new AbortController()
  aborted.abort()
  const response = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 503 }))
  expect(
    (
      await resilientTransport(response, { attempts: 3, delayMs: 0 })('https://model.invalid/', {
        signal: aborted.signal,
      })
    ).status,
  ).toBe(503)
  expect(response).toHaveBeenCalledOnce()
  const error = new TypeError('cancelled')
  const failure = vi.fn<typeof fetch>().mockRejectedValue(error)
  await expect(
    resilientTransport(failure, { attempts: 3, delayMs: 0 })('https://model.invalid/', {
      signal: aborted.signal,
    }),
  ).rejects.toBe(error)
  expect(failure).toHaveBeenCalledOnce()
})

test('stops waiting for a retry when the caller cancels', async () => {
  const controller = new AbortController()
  const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 503 }))
  const wrapped = resilientTransport(transport, { attempts: 3, delayMs: 100 })
  setTimeout(() => controller.abort(), 5)
  await expect(
    wrapped('https://model.invalid/', { signal: controller.signal }),
  ).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(transport).toHaveBeenCalledOnce()
})
