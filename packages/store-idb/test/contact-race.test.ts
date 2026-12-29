import 'fake-indexeddb/auto'
import { createIdentity, FridayClient, type ChatStore } from '@friday/core'
import { expect, it, vi } from 'vitest'
import { IdbChatStore } from '../src'

it('independent IndexedDB connections merge concurrent rename and agent enrollment', async () => {
  const name = `contact-race-${crypto.randomUUID()}`
  const a = new IdbChatStore(name), b = new IdbChatStore(name)
  const identity = createIdentity().identity, peer = createIdentity().identity
  const first = new FridayClient({ identity, store: a, relays: [] })
  const second = new FridayClient({ identity, store: b, relays: [] })
  await a.putContact({ pubkey: peer.pubkey, name: 'original', addedAt: 1, relays: ['wss://fixture'] })
  let release!: () => void, arrived!: () => void
  const held = new Promise<void>(r => { release = r }), ready = new Promise<void>(r => { arrived = r })
  const get = a.getContact.bind(a)
  // Old client read is deliberately stale. Atomic implementations do not call this API.
  vi.spyOn(a as ChatStore, 'getContact').mockImplementationOnce(async key => {
    const old = await get(key); arrived(); await held; return old
  })
  const rename = first.addContact(peer.pubkey, 'renamed')
  // Let either the legacy read or the atomic transaction finish before enrollment.
  await Promise.race([ready, rename.then(() => {})])
  await second.addContact(peer.pubkey, undefined, { agent: { platform: 'hermes', pairedAt: 2 } })
  release(); await rename
  expect(await b.getContact(peer.pubkey)).toEqual({ pubkey: peer.pubkey, name: 'renamed', addedAt: 1, relays: ['wss://fixture'], agent: { platform: 'hermes', pairedAt: 2 } })
  // Actual overlapping readwrite transactions on independent connections (browser tabs).
  await Promise.all([
    first.addContact(peer.pubkey, 'parallel rename'),
    second.addContact(peer.pubkey, undefined, { agent: { platform: 'hermes', pairedAt: 3 } }),
  ])
  expect(await b.getContact(peer.pubkey)).toMatchObject({ name: 'parallel rename', addedAt: 1, agent: { pairedAt: 3 } })
  await expect(a.updateContact(peer.pubkey, () => { throw new Error('abort merge') })).rejects.toThrow('abort merge')
  expect(await b.getContact(peer.pubkey)).toMatchObject({ name: 'parallel rename', agent: { pairedAt: 3 } })
  await first.removeContact(peer.pubkey)
  await second.addContact(peer.pubkey, 'ordinary')
  expect((await a.getContact(peer.pubkey))?.agent).toBeUndefined()
  await a.close(); await b.close()
})
