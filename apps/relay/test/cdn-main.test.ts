import { expect, it } from 'vitest'
import { main, resolveConfig } from '../src/main'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
it('main enables persistent encrypted CDN beside the db and exposes bounded configurable defaults', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'friday-main-cdn-'))
  const config = resolveConfig({ FRIDAY_RELAY_DB: join(directory, 'relay.db'), PORT: '0', HOST: '127.0.0.1', FRIDAY_CDN_TTL_SECONDS: '12', FRIDAY_CDN_CAPACITY_BYTES: '1000' })
  expect(config.cdn).toEqual({ directory: join(directory, 'cdn'), ttlSeconds: 12, capacityBytes: 1000 })
  const relay = await main(config, () => {})
  try { expect((await fetch(`http://127.0.0.1:${relay.port}/relay?cdn=` , { method: 'POST' })).status).toBe(401) }
  finally { await relay.close() }
})
