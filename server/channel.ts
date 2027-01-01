import { localPeers, maySendToReport } from './organization'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ChannelAdapter } from '@kinyo/being/client'
import { startRelay, SqliteEventStore } from '../apps/relay/src/index'
import { openAgentStore } from './agent-store'
import { type Book, connectOptions, deliveryState } from './contacts'

type Attachment = {
  directory: string
  owner: string
  agent: string
  book: Book
  relay: string
  localPath?: string
}

async function localRelay(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const store = new SqliteEventStore(path)
  try {
    const relay = await startRelay({ host: '127.0.0.1', port: 0, store })
    return {
      url: relay.url + '/relay',
      async close() {
        await relay.close()
        await store.close()
      },
    }
  } catch (error) {
    await store.close()
    throw error
  }
}

/** Loaded by the Being host. No HTTP routes, browser capability or human signing key. */
export function createAdapter(): ChannelAdapter {
  const stores = new Map<string, ReturnType<typeof openAgentStore>>()
  const relays = new Map<string, ReturnType<typeof localRelay>>()
  return {
    async relay(path) {
      const running = relays.get(path) ?? localRelay(path)
      relays.set(path, running)
      try {
        return (await running).url
      } catch (error) {
        relays.delete(path)
        throw error
      }
    },
    async open(value) {
      const { directory, owner, agent, book, relay, localPath } = value as Attachment
      const store = stores.get(directory) ?? openAgentStore(directory)
      stores.set(directory, store)
      return connectOptions(
        { load: () => book, state: deliveryState(store.db, owner, agent, () => book.created) },
        book,
        localPath ? await this.relay(localPath) : relay,
        () => localPeers(store.db, owner, agent),
        (recipient) => maySendToReport(store.db, owner, agent, recipient),
      )
    },
    async close() {
      for (const store of stores.values()) store.close()
      for (const relay of relays.values()) await (await relay).close()
    },
  }
}
