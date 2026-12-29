import { expect, test } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createCdn } from '../src/cdn'

test('bounds active IP buckets independently of the configured upload rate', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'friday-cdn-sources-'))
  let now = 100
  const cdn = await createCdn({ directory, maxQuotaKeys: 3 }, 'ws://localhost/relay', () => now)
  // Requests with no credentials still count against admission before verification.
  const req = {
    method: 'POST',
    url: '/relay?cdn=',
    headers: {},
    complete: true,
    socket: { remoteAddress: '' },
  }
  const res = {
    status: 0,
    setHeader() {},
    writeHead(status: number) {
      this.status = status
    },
    end() {},
  }
  async function attempt(ip: number) {
    req.socket.remoteAddress = '2001:db8::' + ip.toString(16)
    await cdn.handle(req as unknown as IncomingMessage, res as unknown as ServerResponse)
    return res.status
  }
  try {
    // Two independent sources and one global bucket exhaust this instance's quota.
    expect(await attempt(1)).toBe(401)
    expect(await attempt(2)).toBe(401)
    expect(await attempt(3)).toBe(429)
    expect(await attempt(1)).toBe(401)
    now += 61
    expect(await attempt(3)).toBe(401)
  } finally {
    await cdn.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('quota key capacity may be reduced but must preserve room for an upload and the hard ceiling', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'friday-cdn-limits-'))
  try {
    for (const maxQuotaKeys of [2, 3.5, 50001])
      await expect(createCdn({ directory, maxQuotaKeys }, undefined, () => 0)).rejects.toThrow(
        'Invalid CDN limits',
      )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
