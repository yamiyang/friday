import { expect, it, vi } from 'vitest'
import { createIdentity, FridayClient, MemoryChatStore, openWrap } from '../src'

it('keeps system snapshots only in encrypted transport and live events, not persisted chat history', async () => {
  const identity = createIdentity().identity
  const agent = createIdentity().identity
  const store = new MemoryChatStore()
  const client = new FridayClient({ identity, store, relays: [] })
  const captured: any[] = []
  vi.spyOn(client.pool, 'publish').mockImplementation(async event => { captured.push(event); return [] })
  const events: any[] = []
  client.on('message', m => events.push(m))
  await client.send(agent.pubkey, { text: 'hello', system: { v: 1, text: 'private fixture' } })
  expect((await store.listMessages(events[0].conversationId))[0]).not.toHaveProperty('system')
  expect(events[0].system.text).toBe('private fixture')
  expect(captured.map(e => openWrap(agent, e)).find(Boolean)).toMatchObject({ system: { text: 'private fixture' } })
  const before = await store.listMessages(events[0].conversationId)
  await client.send(agent.pubkey, { text: '', parts: [{ type: 'x-agent-capability', data: { v: 1, nonce: 'a'.repeat(32) } }] })
  expect(await store.listMessages(events[0].conversationId)).toEqual(before)
  client.stop()
})
