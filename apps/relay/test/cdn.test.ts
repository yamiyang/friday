import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { startRelay, type RelayOptions, type RunningRelay } from '../src/server'
import { SqliteEventStore } from '../src/store'

const digest = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const running: RunningRelay[] = []
afterEach(async () => { await Promise.all(running.splice(0).map(r => r.close())) })
async function fixture(extra = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'friday-cdn-test-'))
  let now = Math.floor(Date.now() / 1000)
  const relay = await startRelay({ store: new SqliteEventStore(':memory:'), port: 0, host: '127.0.0.1', now: () => now,
    cdn: { directory, ttlSeconds: 10, maxBytes: 128, capacityBytes: 256, ...extra } } as RelayOptions)
  running.push(relay)
  const url = `http://127.0.0.1:${relay.port}/relay?cdn=`
  // Blob mtime uses the filesystem clock. Cross the TTL from after the write,
  // even when the upload crossed a wall-clock second since fixture setup.
  return { directory, url, advance: (n: number) => { now = Math.floor(Date.now() / 1000) + n } }
}
function auth(url: string, body: Uint8Array, overrides = {}) {
  const event = finalizeEvent({ kind: 27235, created_at: Math.floor(Date.now() / 1000), content: '',
    tags: [['u', url], ['method', 'POST'], ['payload', digest(body)], ['nonce', randomBytes(16).toString('hex')]], ...overrides }, generateSecretKey())
  return `Nostr ${Buffer.from(JSON.stringify(event)).toString('base64')}`
}
const upload = (url: string, body: Uint8Array, authorization = auth(url, body)) => fetch(url, { method: 'POST', headers: { authorization, 'content-type': 'application/octet-stream' }, body: Buffer.from(body) })
describe('encrypted CDN real HTTP', () => {
  it('supports browser preflight without credentials and strictly binds configured external proxy URL', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'friday-proxy-cdn-'))
    const relay = await startRelay({ store: new SqliteEventStore(':memory:'), port: 0, host: '127.0.0.1', url: 'wss://public.test/relay', cdn: { directory } })
    running.push(relay)
    const local = `http://127.0.0.1:${relay.port}/relay?cdn=`
    const preflight = await fetch(local, { method: 'OPTIONS', headers: { origin: 'https://page.test' } })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-headers')).toBe('Authorization, Content-Type')
    expect(preflight.headers.get('access-control-allow-credentials')).toBeNull()
    const body = randomBytes(20)
    expect((await upload(local, body, auth('https://public.test/relay?cdn=', body))).status).toBe(201)
    expect((await upload(local, body, auth(local, body))).status).toBe(401)
  })
  it('persists only ciphertext atomically, downloads identical bytes and expires without extending TTL', async () => {
    const f = await fixture(); const body = randomBytes(64)
    const res = await upload(f.url, body)
    expect(res.status).toBe(201)
    const object = await res.json()
    expect(object).toEqual({ id: digest(body), bytes: 64, expiresAt: expect.any(Number) })
    expect(await readFile(join(f.directory, `${object.id}.blob`))).toEqual(body)
    expect((await readdir(f.directory)).sort()).toEqual([`${object.id}.blob`])
    const get = await fetch(f.url + object.id)
    expect(get.headers.get('content-type')).toBe('application/octet-stream')
    expect(get.headers.get('cache-control')).toBe('no-store')
    expect(Buffer.from(await get.arrayBuffer())).toEqual(body)
    f.advance(11)
    expect((await fetch(f.url + object.id)).status).toBe(410)
  })
  it('rejects unauthenticated, wrong URL/method/hash, old, tampered and replayed signed events', async () => {
    const f = await fixture(); const body = randomBytes(20)
    expect((await upload(f.url, body, '')).status).toBe(401)
    for (const overrides of [{ tags: [['u', f.url + 'bad'], ['method', 'POST'], ['payload', digest(body)]] },
      { tags: [['u', f.url], ['method', 'GET'], ['payload', digest(body)]] },
      { tags: [['u', f.url], ['method', 'POST'], ['payload', '0'.repeat(64)]] },
      { created_at: 1 }]) expect((await upload(f.url, body, auth(f.url, body, overrides))).status).toBe(401)
    const signed = auth(f.url, body)
    const parsed = JSON.parse(Buffer.from(signed.slice(6), 'base64').toString()); parsed.sig = '0'.repeat(128)
    expect((await upload(f.url, body, `Nostr ${Buffer.from(JSON.stringify(parsed)).toString('base64')}`)).status).toBe(401)
    expect((await upload(f.url, body, signed)).status).toBe(201)
    expect((await upload(f.url, body, signed)).status).toBe(401)
  })
  it('bounds chunked uploads/capacity, detects disk tampering and rejects traversal', async () => {
    const f = await fixture()
    expect((await upload(f.url, randomBytes(129))).status).toBe(413)
    // No Content-Length: actual stream length, not a header, must be bounded.
    const huge = randomBytes(129)
    const streamed = await fetch(f.url, { method: 'POST', headers: { authorization: auth(f.url, huge), 'content-type': 'application/octet-stream' }, body: new ReadableStream({ start(c) { c.enqueue(huge); c.close() } }), duplex: 'half' } as RequestInit)
    expect(streamed.status).toBe(413)
    const body = randomBytes(128); const id = digest(body)
    expect((await upload(f.url, body)).status).toBe(201)
    expect((await upload(f.url, randomBytes(128))).status).toBe(201)
    expect((await upload(f.url, randomBytes(17))).status).toBe(507)
    await writeFile(join(f.directory, `${id}.blob`), randomBytes(128))
    expect((await fetch(f.url + id)).status).toBe(422)
    expect((await fetch(f.url + '../private')).status).toBe(400)
  })
  it('serializes concurrent duplicate/capacity writes and cleans only expired owned objects', async () => {
    const f = await fixture(); const body = randomBytes(128)
    const results = await Promise.all([upload(f.url, body), upload(f.url, body)])
    expect(results.map(r => r.status)).toEqual([201, 201])
    expect(await readdir(f.directory)).toHaveLength(1)
    await writeFile(join(f.directory, 'unrelated.txt'), 'preserve')
    f.advance(11)
    expect((await upload(f.url, randomBytes(128), auth(f.url, body, { created_at: Math.floor(Date.now() / 1000) + 11 }))).status).toBe(401)
    const next = randomBytes(128)
    expect((await upload(f.url, next, auth(f.url, next, { created_at: Math.floor(Date.now() / 1000) + 11 }))).status).toBe(201)
    expect(await readFile(join(f.directory, 'unrelated.txt'), 'utf8')).toBe('preserve')
    expect((await readdir(f.directory)).filter(n => n.endsWith('.blob'))).toHaveLength(1)
  })
})
