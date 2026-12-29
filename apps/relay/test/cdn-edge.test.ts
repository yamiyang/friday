import { EventEmitter } from 'node:events'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, rm, mkdir, symlink, writeFile, readdir } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { afterEach, test, expect, vi } from 'vitest'
import { createCdn } from '../src/cdn'
import { resolveConfig } from '../src/main'

const fault = vi.hoisted(() => ({ noSpace: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (fault.noSpace && args[1] === 'wx')
        throw Object.assign(new Error('Full'), { code: 'ENOSPC' })
      return actual.open(...args)
    },
  }
})
const now = () => Math.floor(Date.now() / 1000)
const roots: string[] = []
const active: Awaited<ReturnType<typeof createCdn>>[] = []
type CDN = (typeof active)[number]
async function root() {
  const dir = await mkdtemp(join(tmpdir(), 'friday-cdn-edge-'))
  roots.push(dir)
  return dir
}
async function setup(url?: string) {
  const directory = await root()
  const cdn = await createCdn(
    { directory, ttlSeconds: 1, downloadSlots: 1, totalTimeoutMs: 250 },
    url,
    now,
  )
  active.push(cdn)
  return { directory, cdn }
}
afterEach(async () => {
  fault.noSpace = false
  vi.useRealTimers()
  for (const c of active.splice(0)) await c.close()
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})

const bytes = randomBytes(32)
const id = createHash('sha256').update(bytes).digest('hex')
const path = '/relay?cdn='
const addr = 'http://[::1]:7447' + path
const tags = [
  ['u', addr],
  ['method', 'POST'],
  ['payload', id],
]
function sign(input = tags) {
  const event = finalizeEvent(
    { kind: 27235, content: '', created_at: now(), tags: input },
    generateSecretKey(),
  )
  return 'Nostr ' + Buffer.from(JSON.stringify(event)).toString('base64')
}

function exchange(
  method: string,
  url?: string,
  authorization = '',
  type = 'application/octet-stream',
) {
  const req = Object.assign(new EventEmitter(), {
    method,
    url,
    complete: true,
    destroyed: false,
    socket: { localAddress: '::1', localPort: 7447 },
    headers: { authorization, 'content-type': type },
    destroy: vi.fn(),
  })
  const res = Object.assign(new EventEmitter(), {
    status: 0,
    writableFinished: false,
    destroyed: false,
    setHeader: vi.fn(),
    writeHead(status: number) {
      this.status = status
    },
    end: vi.fn(),
    destroy: vi.fn(),
  })
  async function send(cdn: CDN) {
    const pending = cdn.handle(req as unknown as IncomingMessage, res as unknown as ServerResponse)
    if (method === 'POST') {
      req.emit('data', bytes)
      req.emit('end')
    }
    await pending
    return res.status
  }
  return { req, res, send }
}
test('CDN config supports individual overrides and rejects unsafe storage', async () => {
  expect(resolveConfig({ FRIDAY_CDN_DIRECTORY: 'media' }).cdn).toEqual({ directory: 'media' })
  expect(resolveConfig({ FRIDAY_CDN_TTL_SECONDS: '10' }).cdn).toEqual({
    directory: 'cdn',
    ttlSeconds: 10,
  })
  const directory = await root()
  for (const maxBytes of [NaN, 0, 16, 11 * 1024 * 1024])
    await expect(createCdn({ directory, maxBytes }, undefined, now)).rejects.toThrow(
      'Invalid CDN limits',
    )
  const link = join(directory, 'link')
  await symlink(directory, link)
  await expect(createCdn({ directory: link }, undefined, now)).rejects.toThrow(
    'Invalid CDN directory',
  )
})
test('invalid routes and a partially received request fail without keeping the socket alive', async () => {
  const { cdn } = await setup()
  expect(await exchange('GET').send(cdn)).toBe(400)
  expect(await exchange('GET', path).send(cdn)).toBe(405)
  expect(await exchange('POST', path + id).send(cdn)).toBe(400)
  const invalid = exchange('PUT', path)
  invalid.req.complete = false
  expect(await invalid.send(cdn)).toBe(405)
  expect(invalid.req.destroy).not.toHaveBeenCalled()
  invalid.res.emit('finish')
  expect(invalid.req.destroy).toHaveBeenCalledOnce()
})
test('IPv6 upload authentication rejects invalid JSON, ambiguous tags, and wrong MIME types', async () => {
  const { cdn } = await setup()
  for (const header of [
    'Nostr YQ==',
    sign(tags.slice(0, 2)),
    sign([...tags, ['extra', 'x']]),
    sign([...tags, ['payload', id]]),
    sign([...tags, ['nonce']]),
  ])
    expect(await exchange('POST', path, header).send(cdn)).toBe(401)
  expect(await exchange('POST', path, sign(), 'text/plain').send(cdn)).toBe(415)
  expect(await exchange('POST', path, sign()).send(cdn)).toBe(201)
})
test('a missing, corrupt or non-file object is never served or overwritten', async () => {
  const { cdn, directory } = await setup()
  const get = async () => {
    const item = exchange('GET', path + id)
    const status = await item.send(cdn)
    item.res.emit('finish')
    return status
  }
  expect(await get()).toBe(410)
  const blob = join(directory, id + '.blob')
  await mkdir(blob)
  expect(await get()).toBe(422)
  expect(await exchange('POST', path, sign()).send(cdn)).toBe(422)
  await rm(blob, { recursive: true })
  await writeFile(blob, randomBytes(bytes.length))
  expect(await exchange('POST', path, sign()).send(cdn)).toBe(422)
  await writeFile(blob, randomBytes(1))
  expect(await exchange('POST', path, sign()).send(cdn)).toBe(422)
})
test('disk full before staging leaves no orphan and allows another authenticated upload', async () => {
  const { cdn, directory } = await setup('ws://public.test/relay')
  const upload = () =>
    exchange('POST', path, sign([['u', 'http://public.test' + path], ...tags.slice(1)])).send(cdn)
  fault.noSpace = true
  expect(await upload()).toBe(503)
  expect(await readdir(directory)).toEqual([])
  fault.noSpace = false
  expect(await upload()).toBe(201)
})
test('the periodic sweep resumes after the storage directory becomes available again', async () => {
  vi.useFakeTimers()
  const { cdn, directory } = await setup()
  await rm(directory, { recursive: true })
  await vi.advanceTimersByTimeAsync(1000)
  const missing = exchange('GET', path + id)
  expect(await missing.send(cdn)).toBe(410)
  missing.res.emit('finish')
  await mkdir(directory)
  await writeFile(join(directory, id + '.blob'), bytes)
  await vi.advanceTimersByTimeAsync(3000)
  await cdn.close()
  expect(await readdir(directory)).toEqual([])
})
test('a transport replaying a previously completed response releases the slot only once', async () => {
  vi.useFakeTimers()
  const { cdn } = await setup()
  const ended = exchange('GET', path + id)
  // Some response adapters immediately replay a completion notification on registration.
  ended.res.writableFinished = true
  ended.res.once = function (event, handler) {
    if (event === 'finish') handler()
    return this
  }
  expect(await ended.send(cdn)).toBe(408)
  const held = exchange('GET', path + id)
  expect(await held.send(cdn)).toBe(410)
  expect(await exchange('GET', path + id).send(cdn)).toBe(429)
  await vi.advanceTimersByTimeAsync(250)
  expect(ended.req.destroy).not.toHaveBeenCalled()
  expect(held.req.destroy).toHaveBeenCalledOnce()
})
