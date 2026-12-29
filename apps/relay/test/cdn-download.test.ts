import { afterEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createServer, request, Agent, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCdn } from '../src/cdn'

const disk = vi.hoisted(() => ({ wait: undefined as (() => Promise<void>) | undefined }))
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, lstat: async (...args: Parameters<typeof actual.lstat>) => {
    const stat = await actual.lstat(...args)
    if (String(args[0]).endsWith('.blob') && disk.wait) await disk.wait()
    return stat
  } }
})
const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  disk.wait = undefined
  await Promise.all(closers.splice(0).map(close => close()))
  vi.useRealTimers()
})
async function fixture(totalTimeoutMs = 100) {
  const directory = await mkdtemp(join(tmpdir(), 'friday-cdn-download-'))
  const body = randomBytes(128)
  const id = createHash('sha256').update(body).digest('hex')
  await writeFile(join(directory, `${id}.blob`), body)
  const cdn = await createCdn({ directory, downloadSlots: 1, totalTimeoutMs }, undefined, () => Math.floor(Date.now() / 1000))
  closers.push(() => cdn.close())
  return { cdn, body, url: `/relay?cdn=${id}` }
}
// end() queues a Buffer but deliberately does not flush it or emit finish/close.
function exchange(url: string) {
  const req = Object.assign(new EventEmitter(), {
    method: 'GET', url, headers: {}, complete: true, destroyed: false,
    destroy: vi.fn(function (this: { destroyed: boolean }) { this.destroyed = true }),
  })
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200, destroyed: false, writableEnded: false, writableFinished: false,
    body: undefined as Buffer | string | undefined,
    setHeader: vi.fn(),
    writeHead(status: number) { this.statusCode = status; return this },
    end(body?: Buffer | string) { this.body = body; this.writableEnded = true; return this },
    // No close event: abort must release even if transport callbacks never run.
    destroy: vi.fn(function (this: { destroyed: boolean; body?: Buffer | string }) { this.destroyed = true; this.body = undefined }),
  })
  return { req, res, run: (cdn: Awaited<ReturnType<typeof createCdn>>) => cdn.handle(req as unknown as IncomingMessage, res as unknown as ServerResponse) }
}
it('bounds 20 unflushed responses to one download Buffer; the second GET is 429', async () => {
  const f = await fixture(30_000)
  const responses = Array.from({ length: 20 }, () => exchange(f.url))
  for (const response of responses) await response.run(f.cdn)
  expect(responses.map(({ res }) => res.statusCode)).toEqual([200, ...Array<number>(19).fill(429)])
  expect(responses.filter(({ res }) => Buffer.isBuffer(res.body))).toHaveLength(1)
})
it.each(['finish', 'close'])('releases on %s, not end(), and ignores repeated terminal events', async event => {
  const f = await fixture(30_000)
  const first = exchange(f.url); await first.run(f.cdn)
  const blocked = exchange(f.url); await blocked.run(f.cdn); expect(blocked.res.statusCode).toBe(429)
  first.res.emit(event)
  const second = exchange(f.url); await second.run(f.cdn); expect(second.res.statusCode).toBe(200)
  first.res.emit('finish'); first.res.emit('close')
  const stillBlocked = exchange(f.url); await stillBlocked.run(f.cdn); expect(stillBlocked.res.statusCode).toBe(429)
})
it('uses a nonrenewable GET deadline, destroys both sides and releases without close', async () => {
  const f = await fixture()
  vi.useFakeTimers()
  const first = exchange(f.url); await first.run(f.cdn)
  await vi.advanceTimersByTimeAsync(60)
  first.res.emit('drain')
  await vi.advanceTimersByTimeAsync(39)
  expect(first.res.destroy).not.toHaveBeenCalled()
  const blocked = exchange(f.url); await blocked.run(f.cdn); expect(blocked.res.statusCode).toBe(429)
  await vi.advanceTimersByTimeAsync(1)
  expect(first.res.destroy).toHaveBeenCalledTimes(1)
  expect(first.req.destroy).toHaveBeenCalledTimes(1)
  const second = exchange(f.url); await second.run(f.cdn); expect(second.res.statusCode).toBe(200)
  first.res.emit('close'); first.res.emit('finish')
  const stillBlocked = exchange(f.url); await stillBlocked.run(f.cdn); expect(stillBlocked.res.statusCode).toBe(429)
})
it('cancels the deadline on finish and removes completed downloads from close()', async () => {
  const f = await fixture()
  vi.useFakeTimers()
  const first = exchange(f.url); await first.run(f.cdn)
  first.res.emit('finish')
  await vi.advanceTimersByTimeAsync(200)
  await f.cdn.close()
  expect(first.res.destroy).not.toHaveBeenCalled()
  expect(first.req.destroy).not.toHaveBeenCalled()
})
it('deadline includes queued disk work and prevents late GET publication', async () => {
  const f = await fixture()
  vi.useFakeTimers()
  let entered!: () => void
  let resume!: () => void
  const ready = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { resume = resolve })
  disk.wait = async () => { entered(); await gate }
  const first = exchange(f.url)
  const pending = first.run(f.cdn)
  try {
    await ready
    await vi.advanceTimersByTimeAsync(100)
    expect(first.res.destroy).toHaveBeenCalledTimes(1)
    expect(first.req.destroy).toHaveBeenCalledTimes(1)
    const second = exchange(f.url)
    const queued = second.run(f.cdn)
    disk.wait = undefined; resume()
    await pending; await queued
    expect(first.res.body).toBeUndefined()
    expect(second.res.statusCode).toBe(200)
    expect(second.res.body).toEqual(f.body)
  } finally { disk.wait = undefined; resume(); await pending }
})
it('close() aborts active downloads once and rejects new GETs', async () => {
  const f = await fixture()
  vi.useFakeTimers()
  const first = exchange(f.url); await first.run(f.cdn)
  await f.cdn.close(); await f.cdn.close()
  await vi.advanceTimersByTimeAsync(200)
  expect(first.res.destroy).toHaveBeenCalledTimes(1)
  expect(first.req.destroy).toHaveBeenCalledTimes(1)
  const next = exchange(f.url); await next.run(f.cdn); expect(next.res.statusCode).toBe(503)
})
it('serves valid ciphertext over real HTTP and preserves a finished keepalive socket beyond deadline', async () => {
  const f = await fixture(100)
  const server = createServer((req, res) => { void f.cdn.handle(req, res) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  closers.push(async () => { agent.destroy(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) })
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}${f.url}`
  const get = () => new Promise<{ status: number | undefined; body: Buffer; reused: boolean }>((resolve, reject) => {
    const req = request(url, { agent }, res => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), reused: req.reusedSocket }))
    })
    req.on('error', reject); req.end()
  })
  const first = await get(); expect(first.status).toBe(200); expect(first.body).toEqual(f.body)
  await new Promise(resolve => setTimeout(resolve, 160))
  const second = await get(); expect(second.status).toBe(200); expect(second.body).toEqual(f.body); expect(second.reused).toBe(true)
})
