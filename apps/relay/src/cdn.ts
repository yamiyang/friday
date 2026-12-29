import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, lstat, open, readdir, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { verifyEvent } from 'nostr-tools/pure'
import { isEvent } from './policy'

export interface CdnOptions {
  directory: string
  ttlSeconds?: number
  /** Ciphertext bytes (includes the 16 byte AES-GCM tag). */
  maxBytes?: number
  capacityBytes?: number
  maxObjects?: number
  /** Per-window quota keys, including global, IP, and owner buckets. Range 3–50,000. */
  maxQuotaKeys?: number
  uploadsPerMinute?: number
  uploadsPerMinutePerIp?: number
  dailyBytes?: number
  dailyBytesPerIp?: number
  dailyBytesPerOwner?: number
  uploadSlots?: number
  downloadSlots?: number
  /** Nonrenewable wall-clock deadline, including queued disk work and download flushing. */
  totalTimeoutMs?: number
  temporaryTtlSeconds?: number
}
const ID = /^[a-f0-9]{64}$/
const OWNED = /^[a-f0-9]{64}\.blob$/
const sha = (body: Uint8Array) => createHash('sha256').update(body).digest('hex')
class HttpError extends Error { readonly status: number; constructor(status: number) { super('CDN unavailable'); this.status = status } }
export async function createCdn(opts: CdnOptions, publicRelay: string | undefined, now: () => number) {
  const ttl = opts.ttlSeconds ?? 7 * 86400
  const limit = opts.maxBytes ?? 10 * 1024 * 1024 + 16
  const capacity = opts.capacityBytes ?? 1024 * 1024 * 1024
  const maxObjects = opts.maxObjects ?? 4096
  const maxQuotaKeys = opts.maxQuotaKeys ?? 50_000
  if (!Number.isSafeInteger(maxQuotaKeys) || maxQuotaKeys < 3 || maxQuotaKeys > 50_000) throw new Error('Invalid CDN limits')
  const uploadSlots = opts.uploadSlots ?? 4
  const downloadSlots = opts.downloadSlots ?? 8
  const totalTimeoutMs = opts.totalTimeoutMs ?? 30_000
  const temporaryTtl = opts.temporaryTtlSeconds ?? 300
  const rateLimit = opts.uploadsPerMinute ?? 30
  const ipRateLimit = opts.uploadsPerMinutePerIp ?? 30
  const dailyLimit = opts.dailyBytes ?? 256 * 1024 * 1024
  const ipDailyLimit = opts.dailyBytesPerIp ?? 256 * 1024 * 1024
  const ownerDailyLimit = opts.dailyBytesPerOwner ?? 64 * 1024 * 1024
  if (![ttl, limit, capacity, maxObjects, uploadSlots, downloadSlots, totalTimeoutMs, temporaryTtl, rateLimit, ipRateLimit, dailyLimit, ipDailyLimit, ownerDailyLimit].every(n => Number.isSafeInteger(n) && n > 0) || limit < 17 || limit > 10 * 1024 * 1024 + 16) throw new Error('Invalid CDN limits')
  await mkdir(opts.directory, { recursive: true, mode: 0o700 })
  if (!(await lstat(opts.directory)).isDirectory() || (await lstat(opts.directory)).isSymbolicLink()) throw new Error('Invalid CDN directory')
  const seen = new Map<string, number>()
  let tail: Promise<unknown> = Promise.resolve()
  let uploads = 0
  let downloads = 0
  let closed = false
  const deadlines = new Map<IncomingMessage, () => void>()
  // Process-local windows, bounded by global rate and a hard key cap. Restart resets
  // rate/owner attribution, NOT disk capacity. Public quotas bound abuse, not all Sybils.
  // Never trust XFF: behind the current nginx all clients share its socket IP quota.
  type Window = { expires: number; used: number }
  const rates = new Map<string, Window>()
  const budgets = new Map<string, Window>()
  const window = (map: Map<string, Window>, key: string, seconds: number) => {
    for (const [k, value] of map) if (value.expires <= now()) map.delete(k)
    let value = map.get(key)
    if (!value) {
      if (map.size >= maxQuotaKeys) throw new HttpError(429)
      value = { expires: now() + seconds, used: 0 }; map.set(key, value)
    }
    return value
  }
  const admission = (ip: string) => {
    const global = window(rates, 'global', 60)
    const source = window(rates, `ip:${ip}`, 60)
    if (global.used >= rateLimit || source.used >= ipRateLimit) throw new HttpError(429)
    global.used++; source.used++
  }
  const charge = (ip: string, owner: string, bytes: number) => {
    const entries: [Window, number][] = [
      [window(budgets, 'global', 86400), dailyLimit],
      [window(budgets, `ip:${ip}`, 86400), ipDailyLimit],
      [window(budgets, `owner:${owner}`, 86400), ownerDailyLimit],
    ]
    if (entries.some(([value, max]) => value.used + bytes > max)) throw new HttpError(429)
    // Received bytes are charged even for invalid hashes, duplicate objects and disk failures.
    for (const [value] of entries) value.used += bytes
  }
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const work = tail.then(fn); tail = work.catch(() => {}); return work
  }
  const clean = async () => {
    let used = 0; let objects = 0
    for (const name of await readdir(opts.directory)) {
      const temporary = /^[a-f0-9]{64}\.[a-f0-9]{24}\.tmp$/.test(name)
      if (!OWNED.test(name) && !temporary) continue
      const path = join(opts.directory, name)
      const stat = await lstat(path)
      if (!stat.isFile() || stat.isSymbolicLink()) continue
      if (stat.mtimeMs / 1000 + (temporary ? temporaryTtl : ttl) <= now()) await unlink(path)
      else { used += stat.size; objects++ }
    }
    return { used, objects }
  }
  await clean()
  const timer = setInterval(() => { void serial(clean).catch(() => {}) }, Math.min(ttl * 1000, 60_000))
  timer.unref()
  const send = (res: ServerResponse, status: number, value?: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    res.end(value === undefined ? JSON.stringify({ error: '图片暂存不可用' }) : JSON.stringify(value))
  }
  const authenticate = (req: IncomingMessage, url: string) => {
    const header = req.headers.authorization
    if (!header || header.length > 8192 || !/^Nostr [A-Za-z0-9+/]+={0,2}$/.test(header)) throw new HttpError(401)
    let event: unknown
    try { event = JSON.parse(Buffer.from(header.slice(6), 'base64').toString('utf8')) } catch { throw new HttpError(401) }
    // JSON snapshot has no nostr-tools cached verification Symbol; always fresh signature verification.
    if (!isEvent(event) || event.kind !== 27235 || event.content !== '' || !Number.isSafeInteger(event.created_at) || Math.abs(now() - event.created_at) > 60 || !verifyEvent(event)) throw new HttpError(401)
    if (event.tags.length < 3 || event.tags.length > 4 || event.tags.some(t => t.length !== 2 || !['u', 'method', 'payload', 'nonce'].includes(t[0]!))) throw new HttpError(401)
    const tag = (name: string) => { const ts = event.tags.filter(t => t[0] === name); return ts.length === 1 ? ts[0]![1] : undefined }
    if (tag('u') !== url || tag('method') !== 'POST' || !ID.test(tag('payload') ?? '')) throw new HttpError(401)
    for (const [id, expires] of seen) if (expires < now()) seen.delete(id)
    if (seen.has(event.id) || seen.size >= 10000) throw new HttpError(401)
    seen.set(event.id, event.created_at + 61)
    return { hash: tag('payload')!, owner: event.pubkey }
  }
  return {
    async close() { closed = true; clearInterval(timer); for (const abort of deadlines.values()) abort(); await tail },
    async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
      res.setHeader('access-control-allow-origin', '*')
      let slot: 'upload' | 'download' | undefined
      let deadline: ReturnType<typeof setTimeout> | undefined
      let expired = false
      let downloadReleased = false
      const checkDeadline = () => { if (expired || closed || downloadReleased || req.destroyed && !req.complete) throw new HttpError(408) }
      try {
        if (closed) throw new HttpError(503)
        const raw = req.url ?? ''
        if (!/^\/relay\?cdn=([a-f0-9]{64})?$/.test(raw)) throw new HttpError(400)
        if (req.method === 'OPTIONS') {
          res.writeHead(204, { 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'Authorization, Content-Type', 'cache-control': 'no-store' }); res.end(); return
        }
        const id = raw.slice('/relay?cdn='.length)
        if (req.method === 'POST') {
          if (id) throw new HttpError(400)
          let origin: string
          if (publicRelay) { const u = new URL(publicRelay); u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:'; origin = u.origin }
          else { const a = req.socket.localAddress; origin = `http://${a?.includes(':') ? `[${a}]` : a}:${req.socket.localPort}` }
          const ip = req.socket.remoteAddress ?? 'unknown'
          admission(ip)
          if (uploads >= uploadSlots) throw new HttpError(429)
          uploads++; slot = 'upload'
          const abort = () => { expired = true; req.destroy(new HttpError(408)); res.destroy() }
          deadlines.set(req, abort)
          deadline = setTimeout(abort, totalTimeoutMs); deadline.unref()
          const { hash: expectedHash, owner } = authenticate(req, origin + raw)
          if (req.headers['content-type'] !== 'application/octet-stream') throw new HttpError(415)
          if (Number(req.headers['content-length']) > limit) throw new HttpError(413)
          const chunks: Buffer[] = []; let bytes = 0
          // Both streamed size and byte quotas apply without trusting Content-Length.
          await new Promise<void>((resolve, reject) => {
            const cleanup = () => { req.off('data', data); req.off('end', end); req.off('error', error); req.off('aborted', aborted) }
            const error = (err: Error) => { cleanup(); reject(err) }
            const aborted = () => error(new HttpError(408))
            const end = () => { cleanup(); resolve() }
            const data = (chunk: Buffer) => {
              try {
                checkDeadline()
                bytes += chunk.length
                if (bytes > limit) throw new HttpError(413)
                charge(ip, owner, chunk.length)
                chunks.push(chunk)
              } catch (err) { req.pause(); cleanup(); reject(err) }
            }
            req.on('data', data); req.once('end', end); req.once('error', error); req.once('aborted', aborted)
          })
          checkDeadline()
          const body = Buffer.concat(chunks)
          if (sha(body) !== expectedHash) throw new HttpError(401)
          if (body.length < 17) throw new HttpError(400)
          const result = await serial(async () => {
            checkDeadline()
            const { used, objects } = await clean()
            const path = join(opts.directory, `${expectedHash}.blob`)
            try {
              const stat = await lstat(path)
              if (!stat.isFile() || stat.isSymbolicLink()) throw new HttpError(422)
              const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
              try { if (stat.size !== bytes || sha(await file.readFile()) !== expectedHash) throw new HttpError(422) } finally { await file.close() }
              return { id: expectedHash, bytes, expiresAt: Math.floor(stat.mtimeMs / 1000) + ttl }
            } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err }
            if (used + bytes > capacity || objects >= maxObjects) throw new HttpError(507)
            const temporary = join(opts.directory, `${expectedHash}.${randomBytes(12).toString('hex')}.tmp`)
            let created = false
            try {
              checkDeadline()
              const file = await open(temporary, 'wx', 0o600); created = true
              try { await file.writeFile(body); checkDeadline(); await file.sync() } finally { await file.close() }
              checkDeadline()
              await rename(temporary, path)
              const directory = await open(opts.directory, 'r')
              try { await directory.sync() } finally { await directory.close() }
              checkDeadline()
              return { id: expectedHash, bytes, expiresAt: Math.floor((await lstat(path)).mtimeMs / 1000) + ttl }
            } finally {
              // Includes write, fsync, close and rename failures. If unlink itself fails,
              // clean() still counts this owned orphan against bytes/inodes until safe TTL.
              if (created) try { await unlink(temporary) } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err }
            }
          })
          send(res, 201, result)
        } else if (req.method === 'GET' && ID.test(id)) {
          if (downloads >= downloadSlots) throw new HttpError(429)
          downloads++; slot = 'download'
          // end(body) only queues the Buffer. Keep its slot and absolute deadline
          // until the transport finishes/closes, including error responses.
          const release = () => {
            if (downloadReleased) return
            downloadReleased = true
            downloads--
            if (deadline) clearTimeout(deadline)
            deadlines.delete(req)
            res.off('finish', release); res.off('close', release)
          }
          const abort = () => {
            if (downloadReleased) return
            expired = true
            release()
            res.destroy(); req.destroy()
          }
          res.once('finish', release); res.once('close', release)
          deadlines.set(req, abort)
          deadline = setTimeout(abort, totalTimeoutMs); deadline.unref()
          if (res.destroyed || res.writableFinished) release()
          checkDeadline()
          const body = await serial(async () => {
            checkDeadline()
            const path = join(opts.directory, `${id}.blob`)
            let stat
            try { stat = await lstat(path) } catch { throw new HttpError(410) }
            checkDeadline()
            if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) throw new HttpError(422)
            if (stat.mtimeMs / 1000 + ttl <= now()) { await unlink(path); throw new HttpError(410) }
            const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
            try { const data = await file.readFile(); checkDeadline(); if (sha(data) !== id) throw new HttpError(422); return data } finally { await file.close() }
          })
          checkDeadline()
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(body)
        } else throw new HttpError(405)
      } catch (err) { if (!res.destroyed && !res.writableEnded) send(res, err instanceof HttpError ? err.status : 503) }
      finally {
        if (slot !== 'download') {
          if (deadline) clearTimeout(deadline)
          deadlines.delete(req)
        }
        if (slot === 'upload') uploads--
        // Rejected/oversize request bodies are not drained into memory or allowed on keepalive.
        if (!req.complete && !req.destroyed) {
          if (res.writableFinished || res.destroyed) req.destroy()
          else res.once('finish', () => req.destroy())
        }
      }
    },
  }
}
