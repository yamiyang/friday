import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { localPeers, organization, organizationSchema, organizationTools } from '../server/organization'
import { changeBook, connectOptions, outboundAddress } from '../server/contacts'

const alice = {
  id: 'alice',
  name: 'Alice',
  kind: 'being' as const,
  address: 'being:' + 'a'.repeat(64),
}
const bob = { id: 'bob', name: 'Bob', kind: 'human' as const, address: 'human:' + 'b'.repeat(64) }
const eve = { id: 'eve', name: 'Eve', kind: 'being' as const, address: null }
const kate = {
  id: 'kate',
  name: 'Kate',
  kind: 'human' as const,
  address: 'human:' + 'c'.repeat(64),
}

test('a transactional move changes same-parent peers and direct reports immediately', () => {
  using db = new DatabaseSync(':memory:')
  db.exec(organizationSchema)
  const tree = organization(db, 'profile')
  for (const member of [alice, bob, eve, kate]) tree.add(member)
  tree.move('bob', 'alice')
  tree.move('eve', 'alice')
  tree.move('kate', 'bob')
  expect(tree.relations('bob')).toMatchObject({
    self: bob,
    manager: alice,
    siblings: [eve],
    peers: [eve],
    reports: [kate],
  })
  expect(tree.relations('alice')).toMatchObject({
    self: alice,
    manager: null,
    siblings: [],
    peers: [],
    reports: [bob, eve],
  })
  expect(() => tree.move('alice', 'kate')).toThrow('CYCLE')
  expect(() => tree.move('bob', 'bob')).toThrow('CYCLE')
  expect(() => tree.move('bob', 'missing')).toThrow('MEMBER_NOT_FOUND')
  expect(() => tree.move('unknown', null)).toThrow('MEMBER_NOT_FOUND')
  expect(() => tree.add(alice)).toThrow('MEMBER_EXISTS')
  expect(tree.relations('unknown')).toEqual({
    self: null,
    manager: null,
    siblings: [],
    peers: [],
    reports: [],
  })
  expect(tree.relations('eve')?.siblings).toEqual([{ ...bob, parent: 'alice' }])
  expect(tree.relations('eve')?.peers).toEqual([{ ...bob, parent: 'alice' }])
  tree.move('bob', null)
  expect(tree.relations('eve')?.siblings).toEqual([])
  expect(tree.relations('eve')?.peers).toEqual([])
  expect(tree.relations('bob')?.self).toEqual({ ...bob, parent: null })
  expect(tree.relations('bob')?.siblings).toEqual([{ ...alice, parent: null }])
  expect(tree.relations('bob')?.peers).toEqual([{ ...alice, parent: null }])
  tree.address('alice', null)
  expect(tree.relations('eve')?.manager?.address).toBeNull()
  expect(organization(db, 'another profile').list()).toEqual([])
})
test('root owner relations include self and siblings without inventing a manager', () => {
  using db = new DatabaseSync(':memory:')
  db.exec(organizationSchema)
  const tree = organization(db, 'profile')
  tree.add(alice)
  tree.add(bob)
  tree.move('bob', null)
  const root = tree.relations('alice')
  expect(root.self).toEqual({ ...alice, parent: null })
  expect(root.manager).toBeNull()
  expect(root.siblings).toEqual([{ ...bob, parent: null }])
  expect(root.reports).toEqual([])
})

test('a tool only returns the caller’s relations in the approved Chat profile', async () => {
  using db = new DatabaseSync(':memory:')
  db.exec(organizationSchema)
  const tree = organization(db, 'profile')
  tree.add(alice)
  tree.add(bob)
  tree.move('bob', 'alice')
  const entries = organizationTools(db)
  expect(entries({ name: 'Alice' })).toBeUndefined()
  expect(entries({ name: 'Bob', device: 'profile' })).toBeUndefined()
  expect(entries({ name: 'Alice', device: 'different profile' })).toBeUndefined()
  const tool = entries({ name: 'Alice', device: 'profile' })!.tools[0]!
  expect(tool).toMatchObject({ name: 'org.relations', fields: [], write: false, approval: false })
  expect(tool.description).toContain('self')
  expect(tool.description).toContain('siblings')
  expect(tool.description).toContain('reports')
  expect(JSON.parse(await tool.execute({}, {} as never))).toMatchObject({
    self: { ...alice, parent: null },
    manager: null,
    siblings: [],
    peers: [],
    reports: [bob],
  })
})
test('the Chat transport recognizes explicit addresses without adding contacts', () => {
  expect(outboundAddress(alice.address, 'a'.repeat(64))).toBeUndefined()
  expect(outboundAddress(alice.address)).toEqual({
    id: 'a'.repeat(64),
    name: alice.address,
    kind: 'agent',
    channel: 'chat',
  })
  expect(outboundAddress(bob.address)).toEqual({
    id: 'b'.repeat(64),
    name: bob.address,
    kind: 'human',
    channel: 'chat',
  })
  expect(outboundAddress('https://peer.example')).toEqual({
    id: 'https://peer.example',
    name: 'https://peer.example',
    kind: 'agent',
    channel: 'web',
    plaintext: true,
  })
  for (const invalid of [
    'name',
    'human:xyz',
    'http://peer.example',
    'https://localhost',
    'https://a:b@peer.example',
  ])
    expect(outboundAddress(invalid)).toBeUndefined()
})

import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openAgentStore } from '../server/agent-store'
import { createPlugins } from '../server/being-plugins'

test('the Chat companion supplies separate messaging and organization plugins', async () => {
  const home = mkdtempSync(join(tmpdir(), 'friday-org-'))
  const directory = join(home, 'custom')
  const store = openAgentStore(directory)
  const tree = organization(store.db, 'profile')
  tree.add(alice)
  tree.add(bob)
  const plugins = createPlugins({ home, env: { FRIDAY_CHAT_HOME: directory } })
  const org = plugins[1]!
  const another = createPlugins({ home, env: {} })
  try {
    expect(plugins.map(({ id }) => id)).toEqual(['chat.messaging', 'chat.organization', 'chat.subsessions'])
    expect(plugins[0]?.channel).toBeDefined()
    expect(org.tools?.({ name: 'Alice' })).toBeUndefined()
    const tool = org.tools?.({ name: 'Alice', device: 'profile' })?.tools[0]
    expect(tool?.name).toBe('org.relations')
    tree.move('bob', 'alice')
    expect(JSON.parse(await tool!.execute({}, {} as never))).toMatchObject({ reports: [bob] })
    expect(another[1]?.tools?.({ name: 'Alice', device: 'profile' })).toBeUndefined()
  } finally {
    await plugins[2]?.close?.()
    await org.close?.()
    await another[1]?.close?.()
    store.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('Chat exposes the dialer through the transport and blocks the Being’s own key', () => {
  const book = changeBook(undefined, { op: 'enable', owner: 'f'.repeat(64), name: 'Owner' })
  const state = {} as Parameters<typeof connectOptions>[0]['state']
  const options = connectOptions({ load: () => book, state }, book, 'ws://127.0.0.1/relay')
  expect(options.contacts()).toHaveLength(1)
  expect(options.outbound?.('being:' + options.self)).toBeUndefined()
  expect(options.outbound?.(alice.address)?.id).toBe('a'.repeat(64))
})


test('removing an organization member promotes reports and refuses the root', () => {
  using db = new DatabaseSync(':memory:')
  db.exec(organizationSchema)
  const tree = organization(db, 'profile')
  tree.adopt(
    { id: 'owner', name: 'Owner', kind: 'human', address: 'human:' + '0'.repeat(64) },
    [alice, bob, eve],
  )
  tree.move('bob', 'alice')
  expect(() => tree.remove('owner')).toThrow('FIXED_ROOT')
  expect(tree.remove('missing')).toEqual({ removed: false, movedReports: 0 })
  expect(tree.remove('alice')).toEqual({ removed: true, movedReports: 1 })
  expect(tree.lookup('alice')).toBeUndefined()
  expect(tree.lookup('bob')?.parent).toBe('owner')
  // A member without a parent and without an owner row still removes cleanly.
  const orphan = organization(db, 'orphan')
  orphan.add(eve)
  expect(orphan.remove('eve')).toEqual({ removed: true, movedReports: 0 })
  expect(orphan.list()).toEqual([])
})


test('local peers are marked local only in the merged contact view', () => {
  using db = new DatabaseSync(':memory:')
  db.exec(organizationSchema)
  db.exec('CREATE TABLE agents (owner TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(owner,id))')
  const tree = organization(db, 'profile')
  const zoe = { id: 'zoe', name: 'Zoe', kind: 'being' as const, address: 'being:' + 'd'.repeat(64) }
  for (const member of [alice, bob, eve, kate, zoe]) tree.add(member)
  const insert = db.prepare('INSERT INTO agents(owner,id) VALUES(?,?)')
  for (const id of ['alice', 'bob', 'eve', 'kate', 'zoe']) insert.run('profile', id)
  const peers = localPeers(db, 'profile', 'alice')
  expect(peers).toEqual([
    { id: 'd'.repeat(64), name: 'Zoe', kind: 'agent', channel: 'chat', access: 'chat', local: true, aliases: ['zoe'] },
  ])
  expect(localPeers(db, 'profile', 'zoe')).toMatchObject([
    { id: 'a'.repeat(64), name: 'Alice', local: true, aliases: ['alice'] },
  ])
  expect(peers[0]).not.toHaveProperty('token')
})
