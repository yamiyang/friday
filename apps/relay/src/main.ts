import { type RunningRelay, startRelay } from './server'
import { SqliteEventStore } from './store'
import { dirname, join } from 'node:path'
import type { CdnOptions } from './cdn'

export interface RelayProcess {
  on(signal: 'SIGINT' | 'SIGTERM', handler: () => void): unknown
  exit(code: number): void
}

export interface RelayConfig {
  cdn?: CdnOptions
  dbPath: string
  port: number
  host: string | undefined
  url: string | undefined
}

/** Environment: PORT, HOST, FRIDAY_RELAY_DB, FRIDAY_RELAY_URL. */
export function resolveConfig(env: Record<string, string | undefined>): RelayConfig {
  return {
    dbPath: env.FRIDAY_RELAY_DB ?? 'friday-relay.db',
    port: Number(env.PORT ?? 7447),
    host: env.HOST,
    url: env.FRIDAY_RELAY_URL,
    ...(env.FRIDAY_CDN_TTL_SECONDS || env.FRIDAY_CDN_CAPACITY_BYTES || env.FRIDAY_CDN_DIRECTORY ? { cdn: {
      directory: env.FRIDAY_CDN_DIRECTORY ?? join(dirname(env.FRIDAY_RELAY_DB ?? 'friday-relay.db'), 'cdn'),
      ...(env.FRIDAY_CDN_TTL_SECONDS ? { ttlSeconds: Number(env.FRIDAY_CDN_TTL_SECONDS) } : {}),
      ...(env.FRIDAY_CDN_CAPACITY_BYTES ? { capacityBytes: Number(env.FRIDAY_CDN_CAPACITY_BYTES) } : {}),
    } } : {}),
  }
}

export async function main(config: RelayConfig, log: (line: string) => void): Promise<RunningRelay> {
  const store = new SqliteEventStore(config.dbPath)
  const relay = await startRelay({ store, port: config.port, host: config.host, url: config.url,
    cdn: config.cdn ?? { directory: join(dirname(config.dbPath), 'cdn') } })
  log(`Friday relay listening on ${relay.url}`)
  return {
    url: relay.url,
    port: relay.port,
    get connections() {
      return relay.connections
    },
    close: async () => {
      await relay.close()
      await store.close()
    },
  }
}

export async function run(proc: RelayProcess, env: Record<string, string | undefined>, log: (line: string) => void) {
  const relay = await main(resolveConfig(env), log)
  const shutdown = () => {
    void relay.close().then(() => proc.exit(0))
  }
  proc.on('SIGINT', shutdown)
  proc.on('SIGTERM', shutdown)
  return relay
}
