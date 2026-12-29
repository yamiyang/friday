import { afterEach, expect, it, vi } from 'vitest'
import { createServer, request } from 'node:http'
import { mkdtemp, readdir, writeFile, utimes, symlink, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { createCdn, type CdnOptions } from '../src/cdn'

const faults = vi.hoisted(() => ({ stage: '', beforeWrite: undefined as (() => Promise<void>) | undefined }))
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual,
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (faults.stage.includes('unlink') && String(args[0]).endsWith('.tmp')) throw new Error('disk unlink failed')
      return actual.unlink(...args)
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (faults.stage === 'rename') throw new Error('disk rename failed')
      return actual.rename(...args)
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const file = await actual.open(...args)
      if (String(args[0]).endsWith('.tmp')) {
        if (faults.stage.startsWith('write')) file.writeFile = async () => { await actual.writeFile(String(args[0]), 'partial'); throw new Error('disk full') }
        const beforeWrite = faults.beforeWrite
        if (beforeWrite) {
          const write = file.writeFile.bind(file)
          file.writeFile = async (...args: Parameters<typeof file.writeFile>) => { await beforeWrite(); return write(...args) }
        }
        if (faults.stage === 'sync') file.sync = async () => { throw new Error('disk sync failed') }
      }
      return file
    },
  }
})
const hash = (body: Uint8Array) => createHash('sha256').update(body).digest('hex')
const closers: (() => Promise<void>)[] = []
afterEach(async () => { faults.stage = ''; await Promise.all(closers.splice(0).map(close => close())) })
async function fixture(extra: Partial<CdnOptions> = {}, directory?: string) {
  directory ??= await mkdtemp(join(tmpdir(), 'friday-cdn-limits-'))
  let now = Math.floor(Date.now() / 1000)
  const cdn = await createCdn({ directory, maxBytes: 128, ...extra }, undefined, () => now)
  const server = createServer((req, res) => { void cdn.handle(req, res) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  closers.push(async () => { await cdn.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) })
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/relay?cdn=`
  return { url, directory, advance: (seconds: number) => { now += seconds }, now: () => now }
}
function auth(url: string, body: Uint8Array, key = generateSecretKey(), now = Math.floor(Date.now() / 1000)) {
  return `Nostr ${Buffer.from(JSON.stringify(finalizeEvent({ kind: 27235, created_at: now, content: '', tags: [['u', url], ['method', 'POST'], ['payload', hash(body)], ['nonce', randomBytes(8).toString('hex')]] }, key))).toString('base64')}`
}
function upload(f: Awaited<ReturnType<typeof fixture>>, body = randomBytes(17), key = generateSecretKey(), xff = '203.0.113.1') {
  return fetch(f.url, { method: 'POST', headers: { authorization: auth(f.url, body, key, f.now()), 'content-type': 'application/octet-stream', 'x-forwarded-for': xff }, body })
}
it('rejects sub-GCM objects before they consume inodes', async () => {
  const f = await fixture()
  for (const size of [0, 1, 16]) expect((await upload(f, randomBytes(size))).status).toBe(400)
  expect(await readdir(f.directory)).toEqual([])
  expect((await upload(f)).status).toBe(201)
})
it('caps object count, including concurrent distinct objects, while duplicates do not add inodes', async () => {
  const f = await fixture({ maxObjects: 2 }); const body = randomBytes(17)
  expect((await upload(f, body)).status).toBe(201)
  expect((await upload(f, body)).status).toBe(201)
  const statuses = (await Promise.all([upload(f), upload(f)])).map(r => r.status).sort()
  expect(statuses).toEqual([201, 507]); expect(await readdir(f.directory)).toHaveLength(2)
})
it('limits socket IP uploads despite rotating signed owners and forged XFF; window resets', async () => {
  const f = await fixture({ uploadsPerMinutePerIp: 2 })
  expect((await upload(f)).status).toBe(201)
  expect((await upload(f, randomBytes(17), generateSecretKey(), '203.0.113.2')).status).toBe(201)
  expect((await upload(f, randomBytes(17), generateSecretKey(), '203.0.113.3')).status).toBe(429)
  f.advance(61); expect((await upload(f)).status).toBe(201)
})
it('enforces global upload rate independently of per-IP rate', async () => {
  const f = await fixture({ uploadsPerMinute: 1, uploadsPerMinutePerIp: 10 })
  expect((await upload(f)).status).toBe(201)
  expect((await upload(f)).status).toBe(429)
})
it.each(['dailyBytes', 'dailyBytesPerIp', 'dailyBytesPerOwner'] as const)('bounds %s streamed byte budget, not just Content-Length', async quota => {
  const f = await fixture({ [quota]: 34 }); const key = generateSecretKey()
  expect((await upload(f, randomBytes(17), key)).status).toBe(201)
  const body = randomBytes(18)
  const res = await fetch(f.url, { method: 'POST', headers: { authorization: auth(f.url, body, key), 'content-type': 'application/octet-stream' }, body: new ReadableStream({ start(c) { c.enqueue(body); c.close() } }), duplex: 'half' } as RequestInit)
  expect(res.status).toBe(429)
  expect(await readdir(f.directory)).toHaveLength(1)
})
function slow(f: Awaited<ReturnType<typeof fixture>>) {
  const body = randomBytes(100)
  const start = performance.now()
  let interval: ReturnType<typeof setInterval>
  let opened!: () => void
  const ready = new Promise<void>(resolve => { opened = resolve })
  const done = new Promise<number>(resolve => {
    const req = request(f.url, { method: 'POST', headers: { authorization: auth(f.url, body), 'content-type': 'application/octet-stream' } }, res => { res.resume(); res.once('end', () => resolve(performance.now() - start)) })
    req.on('error', () => resolve(performance.now() - start))
    req.on('close', () => clearInterval(interval))
    req.write(body.subarray(0, 1))
    // Allow all four server handlers to acquire slots, rather than only flushing clients.
    const readyTimer = setTimeout(opened, 60)
    req.once('close', () => clearTimeout(readyTimer))
    interval = setInterval(() => req.write(body.subarray(1, 2)), 20)
    // Bound a broken implementation's test without waiting for the old 15s inactivity timer.
    const fallback = setTimeout(() => req.destroy(), 700)
    req.once('close', () => clearTimeout(fallback))
  })
  return { ready, done }
}
it('uses nonrenewable total upload deadlines and keeps downloads available with four slow uploads', async () => {
  const f = await fixture({ totalTimeoutMs: 180 }); const body = randomBytes(17)
  expect((await upload(f, body)).status).toBe(201)
  const streams = Array.from({ length: 4 }, () => slow(f))
  await Promise.all(streams.map(s => s.ready))
  expect((await upload(f)).status).toBe(429)
  expect((await fetch(f.url + hash(body))).status).toBe(200)
  const elapsed = await Promise.all(streams.map(s => s.done))
  expect(Math.max(...elapsed)).toBeLessThan(500)
  expect((await upload(f)).status).toBe(201)
  expect((await readdir(f.directory)).filter(n => n.endsWith('.tmp'))).toEqual([])
})
it.each(['write', 'sync', 'rename'])('removes temporary files after %s failure and permits a later upload', async stage => {
  const f = await fixture(); faults.stage = stage
  expect((await upload(f)).status).toBe(503)
  expect(await readdir(f.directory)).toEqual([])
  faults.stage = ''; expect((await upload(f)).status).toBe(201)
})
it('startup accounts fresh owned tmp bytes/inodes and safely reaps only stale regular owned tmp files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'friday-cdn-orphans-'))
  const fresh = `${'a'.repeat(64)}.${'b'.repeat(24)}.tmp`
  const stale = `${'c'.repeat(64)}.${'d'.repeat(24)}.tmp`
  const linked = `${'e'.repeat(64)}.${'f'.repeat(24)}.tmp`
  await writeFile(join(directory, fresh), randomBytes(30)); await writeFile(join(directory, stale), 'stale')
  await utimes(join(directory, stale), 1, 1)
  await writeFile(join(directory, 'unrelated.tmp'), 'preserve')
  await symlink(join(directory, 'unrelated.tmp'), join(directory, linked))
  const f = await fixture({ capacityBytes: 40, temporaryTtlSeconds: 1 }, directory)
  expect((await upload(f)).status).toBe(507)
  expect(await readdir(directory)).not.toContain(stale)
  expect(await readFile(join(directory, 'unrelated.tmp'), 'utf8')).toBe('preserve')
  expect(await readdir(directory)).toContain(linked)
  f.advance(2); expect((await upload(f)).status).toBe(201)
  expect(await readdir(directory)).not.toContain(fresh)
})
it('deadline also covers a completed body waiting for disk; no late object publication', async () => {
  const f = await fixture({ totalTimeoutMs: 1000 })
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  faults.beforeWrite = vi.fn(() => blocked)
  try {
    // The rejection must occur inside a fully received upload, before the disk write can finish.
    await expect(upload(f)).rejects.toThrow()
    expect(faults.beforeWrite).toHaveBeenCalledOnce()
    expect(await readdir(f.directory)).toEqual([expect.stringMatching(/\.tmp$/)])
  } finally {
    faults.beforeWrite = undefined
    release()
  }
  await vi.waitFor(async () => expect(await readdir(f.directory)).toEqual([]), { timeout: 3000 })
  expect((await upload(f)).status).toBe(201)
})
it('failed tmp cleanup stays charged against capacity until TTL recovery', async () => {
  const f = await fixture({ capacityBytes: 20, temporaryTtlSeconds: 1 })
  faults.stage = 'write-unlink'
  expect((await upload(f)).status).toBe(503)
  expect((await readdir(f.directory)).filter(n => n.endsWith('.tmp'))).toHaveLength(1)
  faults.stage = ''
  expect((await upload(f)).status).toBe(507)
  f.advance(2)
  expect((await upload(f)).status).toBe(201)
})
it('successful uploads cancel total timers without killing their reused socket', async () => {
  const f = await fixture({ totalTimeoutMs: 80 })
  const body = randomBytes(17)
  expect((await upload(f, body)).status).toBe(201)
  await new Promise(resolve => setTimeout(resolve, 130))
  expect((await fetch(f.url + hash(body))).status).toBe(200)
})
it('daily IP budget survives owner rotation and resets after its window', async () => {
  const f = await fixture({ dailyBytesPerIp: 17 })
  expect((await upload(f)).status).toBe(201)
  expect((await upload(f)).status).toBe(429)
  f.advance(86401)
  expect((await upload(f)).status).toBe(201)
})
it('fresh orphan tmp objects also count against the inode cap', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'friday-cdn-inodes-'))
  await writeFile(join(directory, `${'a'.repeat(64)}.${'b'.repeat(24)}.tmp`), 'partial')
  const f = await fixture({ maxObjects: 1 }, directory)
  expect((await upload(f)).status).toBe(507)
})
