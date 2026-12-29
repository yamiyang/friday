import { describeChatStore } from '@friday/core/testing'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SqliteChatStore } from '../src'
import { createIdentity, FridayClient } from '@friday/core'

describeChatStore('sqlite', async () => new SqliteChatStore(':memory:'))

describe('SqliteChatStore', () => {
  it('independent connections merge parallel contact changes and failed updater rolls back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'friday-contact-'))
    const a = new SqliteChatStore(join(dir, 'chat.db')), b = new SqliteChatStore(join(dir, 'chat.db'))
    const identity = createIdentity().identity, peer = createIdentity().identity
    const first = new FridayClient({ identity, store: a, relays: [], now: () => 1 })
    const second = new FridayClient({ identity, store: b, relays: [], now: () => 2 })
    try {
      await first.addContact(peer.pubkey, 'old')
      await Promise.all([first.addContact(peer.pubkey, 'new'), second.addContact(peer.pubkey, undefined, { agent: { platform: 'hermes', pairedAt: 3 } })])
      expect(await a.getContact(peer.pubkey)).toMatchObject({ name: 'new', addedAt: 1, agent: { platform: 'hermes' } })
      await expect(b.updateContact(peer.pubkey, () => { throw new Error('abort merge') })).rejects.toThrow('abort merge')
      expect(await a.getContact(peer.pubkey)).toMatchObject({ name: 'new', agent: { platform: 'hermes' } })
      await first.removeContact(peer.pubkey); await second.addContact(peer.pubkey, 'ordinary')
      expect((await a.getContact(peer.pubkey))?.agent).toBeUndefined()
    } finally { await a.close(); await b.close(); rmSync(dir, { recursive: true, force: true }) }
  })
  it('persists across reopen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'friday-sqlite-'))
    try {
      const path = join(dir, 'chat.db')
      const first = new SqliteChatStore(path)
      await first.setMeta('k', 'v')
      await first.close()
      const second = new SqliteChatStore(path)
      expect(await second.getMeta('k')).toBe('v')
      await second.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('clamps negative limits', async () => {
    const store = new SqliteChatStore(':memory:')
    expect(await store.listMessages('c', { limit: -5 })).toEqual([])
    await store.close()
  })
})
