import { createIdentity, FridayClient, MemoryChatStore, type ChatStore } from '../src'
import { expect, it, vi } from 'vitest'

it('memory store synchronously merges parallel updates and ordinary re-add does not restore a revoked agent', async () => {
  const store = new MemoryChatStore(), identity = createIdentity().identity, peer = createIdentity().identity
  const client = new FridayClient({ identity, store, relays: [], now: () => 1 })
  await client.addContact(peer.pubkey, 'old')
  await Promise.all([client.addContact(peer.pubkey, 'new'), client.addContact(peer.pubkey, undefined, { agent: { platform: 'hermes', pairedAt: 2 } })])
  expect(await store.getContact(peer.pubkey)).toMatchObject({ name: 'new', addedAt: 1, agent: { platform: 'hermes' } })
  await client.removeContact(peer.pubkey); await client.addContact(peer.pubkey, 'ordinary')
  expect((await store.getContact(peer.pubkey))?.agent).toBeUndefined()
})

it('legacy store fallback serializes this client, recovers after a failed write and serializes explicit deletion', async () => {
  const memory = new MemoryChatStore(), store: ChatStore = {
    getMeta: memory.getMeta.bind(memory), setMeta: memory.setMeta.bind(memory), getContact: memory.getContact.bind(memory), putContact: memory.putContact.bind(memory),
    listContacts: memory.listContacts.bind(memory), removeContact: memory.removeContact.bind(memory), getMessage: memory.getMessage.bind(memory), putMessage: memory.putMessage.bind(memory),
    listMessages: memory.listMessages.bind(memory), listConversations: memory.listConversations.bind(memory), close: memory.close.bind(memory),
  }
  const client = new FridayClient({ identity: createIdentity().identity, store, relays: [], now: () => 1 }), peer = createIdentity().identity
  await client.addContact(peer.pubkey, 'old')
  let release!: () => void, arrived!: () => void
  const held = new Promise<void>(r => { release = r }), ready = new Promise<void>(r => { arrived = r })
  const get = store.getContact.bind(store)
  vi.spyOn(store, 'getContact').mockImplementationOnce(async key => { const old = await get(key); arrived(); await held; return old })
  const rename = client.addContact(peer.pubkey, 'new'); await ready
  const enrollment = client.addContact(peer.pubkey, undefined, { agent: { platform: 'hermes', pairedAt: 2 } })
  release(); await Promise.all([rename, enrollment])
  expect(await get(peer.pubkey)).toMatchObject({ name: 'new', agent: { platform: 'hermes' } })
  vi.spyOn(store, 'putContact').mockRejectedValueOnce(new Error('synthetic failure'))
  await expect(client.addContact(peer.pubkey, 'failed')).rejects.toThrow('synthetic failure')
  await Promise.all([client.removeContact(peer.pubkey), client.addContact(peer.pubkey, 'ordinary')])
  expect(await get(peer.pubkey)).toMatchObject({ name: 'ordinary' }); expect((await get(peer.pubkey))?.agent).toBeUndefined()
})
