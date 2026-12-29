import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { main, resolveConfig, run } from '../src/main'
import { TestClient } from './helpers'

const dirs: string[] = []
const tempDb = () => {
  const dir = mkdtempSync(join(tmpdir(), 'friday-relay-'))
  dirs.push(dir)
  return join(dir, 'relay.db')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('relay main', () => {
  it('resolves configuration from env with defaults', () => {
    expect(resolveConfig({})).toEqual({ dbPath: 'friday-relay.db', port: 7447, host: undefined, url: undefined })
    expect(resolveConfig({ FRIDAY_RELAY_DB: '/x.db', PORT: '9000', HOST: '0.0.0.0', FRIDAY_RELAY_URL: 'wss://r' })).toEqual({
      dbPath: '/x.db',
      port: 9000,
      host: '0.0.0.0',
      url: 'wss://r',
    })
  })

  it('starts a persistent relay and closes it', async () => {
    const log = vi.fn()
    const relay = await main({ dbPath: tempDb(), port: 0, host: '127.0.0.1', url: undefined }, log)
    expect(log).toHaveBeenCalledWith(`Friday relay listening on ${relay.url}`)
    const client = await TestClient.connect(relay.url)
    await client.challenge()
    expect(relay.connections).toBe(1)
    client.close()
    await relay.close()
  })

  it('shuts down on signals', async () => {
    const handlers = new Map<string, () => void>()
    const exited = new Promise<number>((resolve) => {
      void run(
        { on: (signal, handler) => handlers.set(signal, handler), exit: resolve },
        { FRIDAY_RELAY_DB: tempDb(), PORT: '0', HOST: '127.0.0.1' },
        () => {},
      )
    })
    await vi.waitFor(() => expect([...handlers.keys()]).toEqual(['SIGINT', 'SIGTERM']))
    handlers.get('SIGTERM')?.()
    expect(await exited).toBe(0)
  })

  it('bin wires process, env and console', async () => {
    vi.resetModules()
    const runMock = vi.fn(async () => {})
    vi.doMock('../src/main', () => ({ run: runMock }))
    await import('../src/bin')
    expect(runMock).toHaveBeenCalledWith(process, process.env, console.log)
    vi.doUnmock('../src/main')
  })
})
