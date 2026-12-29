import { describe, expect, it, vi } from 'vitest'
import {
  type ChatMessage,
  createGroup,
  createIdentity,
  FridayClient,
  type FridayClientOptions,
  GROUPS_KEY,
  groupFromSecretKey,
  groupInviteLink,
  MemoryChatStore,
  parseGroupInvite,
  sealGroupMessage,
  PROFILE_NAME_KEY,
} from '../src'
import { MiniRelay } from './helpers'

let clock = 1_000_000
function makeClient(relay: MiniRelay, overrides: Partial<FridayClientOptions> = {}) {
  return new FridayClient({
    identity: createIdentity().identity,
    store: new MemoryChatStore(),
    relays: ['wss://mini'],
    createSocket: relay.factory,
    now: () => ++clock,
    ...overrides,
  })
}

function nextGroupMessage(client: FridayClient): Promise<ChatMessage> {
  return new Promise((resolve) => {
    const off = client.on('message', (m) => {
      off()
      resolve(m)
    })
  })
}

describe('group chats', () => {
  it.each(['join', 'create'] as const)('%s before start preserves persisted memberships', async (operation) => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    const old = createGroup()
    await store.setMeta(GROUPS_KEY, JSON.stringify([{ id: old.pubkey, name: '已有群', nsec: old.nsec }]))
    const client = makeClient(relay, { store })
    try {
      const added = operation === 'create' ? await client.createGroup('新群') : createGroup()
      if (operation === 'join') await client.joinGroup(added, '新群')
      expect(client.listGroups().map((g) => g.id).sort()).toEqual([old.pubkey, added.pubkey].sort())
      const stored = JSON.parse((await store.getMeta(GROUPS_KEY))!) as { id: string }[]
      expect(stored.map((g) => g.id).sort()).toEqual([old.pubkey, added.pubkey].sort())
    } finally {
      client.stop()
    }
  })

  it.each(['resolve', 'read', 'list'] as const)('offline %s loads local groups without sockets', async (operation) => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    const group = createGroup()
    const empty = createGroup()
    await store.setMeta(GROUPS_KEY, JSON.stringify([
      { id: group.pubkey, name: '本地群', nsec: group.nsec },
      { id: empty.pubkey, name: '空群', nsec: empty.nsec },
    ]))
    const message = sealGroupMessage(createIdentity().identity, group.pubkey, '作者', { text: '离线历史' }, { createdAt: 100 }).message
    await store.putMessage(message)
    const createSocket = vi.fn(relay.factory)
    const client = makeClient(relay, { store, createSocket })
    if (operation === 'resolve') {
      expect(await client.resolveConversation(group.pubkey)).toEqual({ id: group.pubkey, participants: [client.pubkey, group.pubkey].sort() })
    } else if (operation === 'read') {
      expect(await client.readMessages(group.pubkey)).toEqual([message])
    } else {
      expect(await client.listConversations()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: group.pubkey, title: '本地群', group: { id: group.pubkey, name: '本地群' }, lastMessage: message }),
        expect.objectContaining({ id: empty.pubkey, title: '空群', group: { id: empty.pubkey, name: '空群' } }),
      ]))
    }
    expect(client.listGroups()).toHaveLength(2)
    expect(createSocket).not.toHaveBeenCalled()
  })

  it('sends to a persisted group before explicit start using group encryption', async () => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    const group = createGroup()
    await store.setMeta(GROUPS_KEY, JSON.stringify([{ id: group.pubkey, name: '已有群', nsec: group.nsec }]))
    const client = makeClient(relay, { store })
    try {
      client.pool.connect()
      const sent = await client.send(group.pubkey, '群消息')
      expect(sent.message).toMatchObject({ group: group.pubkey, conversationId: group.pubkey })
      expect(relay.events).toHaveLength(1)
      expect(relay.events[0]!.tags).toEqual([['p', group.pubkey]])
    } finally {
      client.stop()
    }
  })

  it('shares one local membership load across concurrent readers and joins', async () => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    const old = createGroup()
    const added = createGroup()
    const another = createGroup()
    await store.setMeta(GROUPS_KEY, JSON.stringify([{ id: old.pubkey, name: '原群', nsec: old.nsec }]))
    const getMeta = store.getMeta.bind(store)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let loads = 0
    store.getMeta = async (key) => {
      const value = await getMeta(key)
      if (key === GROUPS_KEY) {
        loads++
        await gate
      }
      return value
    }
    const client = makeClient(relay, { store })
    const operations = Promise.all([
      client.resolveConversation(old.pubkey),
      client.listConversations(),
      client.joinGroup(added, '新群'),
      client.joinGroup(another, '另一群'),
    ])
    release()
    try {
      await operations
      expect(loads).toBe(1)
      expect(client.listGroups().map((g) => g.id).sort()).toEqual([old.pubkey, added.pubkey, another.pubkey].sort())
      await client.listConversations()
      await client.start()
      expect(loads).toBe(1)
      expect((JSON.parse((await getMeta(GROUPS_KEY))!) as { id: string }[]).map((g) => g.id).sort())
        .toEqual([old.pubkey, added.pubkey, another.pubkey].sort())
    } finally {
      client.stop()
    }
  })

  it('serializes concurrent membership writes so a slower save cannot overwrite a later join', async () => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    const client = makeClient(relay, { store })
    await client.start()
    const first = createGroup()
    const second = createGroup()
    const setMeta = store.setMeta.bind(store)
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let entered!: () => void
    const saving = new Promise<void>((resolve) => { entered = resolve })
    let writes = 0
    store.setMeta = async (key, value) => {
      if (key === GROUPS_KEY && ++writes === 1) {
        entered()
        await gate
      }
      await setMeta(key, value)
    }
    const joiningFirst = client.joinGroup(first, '一')
    await saving
    const joiningSecond = client.joinGroup(second, '二')
    await Promise.resolve()
    await Promise.resolve()
    release()
    try {
      await Promise.all([joiningFirst, joiningSecond])
      expect((JSON.parse((await store.getMeta(GROUPS_KEY))!) as { id: string }[]).map((g) => g.id).sort())
        .toEqual([first.pubkey, second.pubkey].sort())
    } finally {
      client.stop()
    }
  })

  it.each(['join', 'rename'] as const)('rolls back in-memory membership when a %s save fails', async (operation) => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    const old = createGroup()
    const added = createGroup()
    const persisted = [{ id: old.pubkey, name: '原群', nsec: old.nsec }]
    await store.setMeta(GROUPS_KEY, JSON.stringify(persisted))
    const client = makeClient(relay, { store })
    try {
      await client.start()
      const failure = new Error('membership save failed')
      vi.spyOn(store, 'setMeta').mockRejectedValueOnce(failure)
      await expect(client.joinGroup(operation === 'join' ? added : old, '新名字')).rejects.toBe(failure)
      expect(client.listGroups()).toEqual(persisted)
      expect(JSON.parse((await store.getMeta(GROUPS_KEY))!)).toEqual(persisted)
      expect((await client.listConversations()).map((g) => g.title)).toEqual(['原群'])
    } finally {
      client.stop()
    }
  })

  it('retries a failed join with history and live subscriptions that survive stop/start', async () => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    const client = makeClient(relay, { store })
    const group = createGroup()
    const author = createIdentity().identity
    const history = sealGroupMessage(author, group.pubkey, '作者', { text: '重试前历史' }, { createdAt: 100 })
    relay.events.push(history.wraps[0]!.event)
    try {
      await client.start()
      vi.spyOn(store, 'setMeta').mockRejectedValueOnce(new Error('membership save failed'))
      await expect(client.joinGroup(group, '失败名字')).rejects.toThrow('membership save failed')
      await client.joinGroup(group, '重试群')
      expect(client.listGroups()).toEqual([{ id: group.pubkey, name: '重试群', nsec: group.nsec }])
      expect(JSON.parse((await store.getMeta(GROUPS_KEY))!)).toEqual(client.listGroups())
      expect(await client.readMessages(group.pubkey)).toEqual([history.message])

      const live = sealGroupMessage(author, group.pubkey, '作者', { text: '重试后实时' }, { createdAt: 101 })
      relay.broadcast(live.wraps[0]!.event)
      await vi.waitFor(async () => expect(await client.readMessages(group.pubkey)).toContainEqual(live.message))

      client.stop()
      const offline = sealGroupMessage(author, group.pubkey, '作者', { text: '停止期间历史' }, { createdAt: 102 })
      relay.events.push(offline.wraps[0]!.event)
      await client.start()
      expect(await client.readMessages(group.pubkey)).toContainEqual(offline.message)
      const restarted = sealGroupMessage(author, group.pubkey, '作者', { text: '重启后实时' }, { createdAt: 103 })
      relay.broadcast(restarted.wraps[0]!.event)
      await vi.waitFor(async () => expect(await client.readMessages(group.pubkey)).toContainEqual(restarted.message))
    } finally {
      client.stop()
    }
  })

  it('does not subscribe to a failed membership after stop/start', async () => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    const old = createGroup()
    const failed = createGroup()
    await store.setMeta(GROUPS_KEY, JSON.stringify([{ id: old.pubkey, name: '原群', nsec: old.nsec }]))
    const client = makeClient(relay, { store })
    try {
      await client.start()
      vi.spyOn(store, 'setMeta').mockRejectedValueOnce(new Error('membership save failed'))
      await expect(client.joinGroup(failed, '失败群')).rejects.toThrow('membership save failed')
      client.stop()
      await client.start()
      const recipients = [...relay.sockets].flatMap((socket) =>
        [...socket.subs.values()].flatMap((filters) => filters.flatMap((filter) => filter['#p'] ?? [])),
      )
      expect(recipients.sort()).toEqual([client.pubkey, old.pubkey].sort())
      expect(client.listGroups()).toEqual([{ id: old.pubkey, name: '原群', nsec: old.nsec }])
    } finally {
      client.stop()
    }
  })

  it('sends group messages sealed by the author and wrapped to the shared key', async () => {
    const relay = new MiniRelay()
    const alice = makeClient(relay)
    const bob = makeClient(relay)
    const group = createGroup()
    await alice.start()
    await alice.joinGroup(group, '测试群')
    await alice.setMyName('Alice')
    await bob.start()
    await bob.joinGroup(group, '测试群')
    await bob.setMyName('Bob')

    const received = nextGroupMessage(bob)
    const sent = await alice.send(group.pubkey, '大家好')
    expect(sent.message).toMatchObject({
      conversationId: group.pubkey,
      group: group.pubkey,
      author: alice.pubkey,
      participants: [alice.pubkey, group.pubkey].sort(),
      senderName: 'Alice',
      text: '大家好',
    })
    const message = await received
    expect(message).toEqual(sent.message)
    // exactly one wrap per message, addressed to the group key, not to any member
    expect(relay.events.filter((e) => e.tags.some((t) => t[0] === 'p' && t[1] === group.pubkey))).toHaveLength(1)
    expect(relay.events.at(-1)!.tags).toEqual([['p', group.pubkey]])
    // the wrap is not readable with a plain member identity
    expect((await bob.readMessages(group.pubkey)).map((m) => m.text)).toEqual(['大家好'])

    const back = nextGroupMessage(alice)
    await bob.send(group.pubkey, { text: 'hi', parts: [{ type: 'status', state: 'done' }] }, { replyTo: sent.message.id })
    expect(await back).toMatchObject({ senderName: 'Bob', replyTo: sent.message.id })

    // conversation listing: group name instead of member names
    const view = await alice.listConversations()
    expect(view).toEqual([
      {
        id: group.pubkey,
        participants: expect.any(Array),
        peers: [],
        title: '测试群',
        isRequest: false,
        lastMessage: expect.objectContaining({ text: 'hi' }),
        group: { id: group.pubkey, name: '测试群' },
      },
    ])
    expect(await alice.resolveConversation(group.pubkey)).toEqual({
      id: group.pubkey,
      participants: [alice.pubkey, group.pubkey].sort(),
    })
    alice.stop()
    bob.stop()
  })

  it('persists membership and resumes group history for rejoining members', async () => {
    const relay = new MiniRelay()
    const store = new MemoryChatStore()
    const group = createGroup()
    const alice = makeClient(relay)
    await alice.start()
    await alice.joinGroup(group, '老友记')

    // history written while the future member is entirely offline
    await alice.send(group.pubkey, 'before')
    await alice.send(group.pubkey, 'after')
    alice.stop()

    const joiner = makeClient(relay, { store })
    const fresh = createGroup()
    await joiner.start()
    await joiner.joinGroup(group, '老友记')
    expect((await joiner.readMessages(group.pubkey)).map((m) => m.text)).toEqual(['before', 'after'])
    expect(await store.getMeta(`group-seen:${group.pubkey}`)).toBeDefined()
    joiner.stop()

    // reload from the store: membership survives
    const reloaded = makeClient(relay, { store, identity: joiner.identity })
    await reloaded.start()
    expect(reloaded.listGroups()).toEqual([expect.objectContaining({ id: group.pubkey, name: '老友记' })])
    const [socket] = [...relay.sockets].slice(-1)
    const filters = [...socket!.subs.values()].at(-1) as { '#p': string[]; since?: number }[]
    expect(filters.some((f) => f['#p']?.[0] === group.pubkey)).toBe(true)
    expect((await reloaded.readMessages(group.pubkey)).map((m) => m.text)).toEqual(['before', 'after'])
    reloaded.stop()

    // broken or mismatched entries are skipped, not fatal
    for (const junk of [
      'broken',
      '42',
      '[]',
      JSON.stringify([null]),
      JSON.stringify([{ id: 'f'.repeat(64), name: 'x', nsec: group.nsec }]),
      JSON.stringify([{ id: fresh.pubkey, name: 'x', nsec: 'nsec1bad' }]),
    ]) {
      await store.setMeta(GROUPS_KEY, junk)
      const broken = makeClient(relay, { store, identity: joiner.identity })
      await broken.start()
      expect(broken.listGroups()).toEqual([])
      broken.stop()
    }

    // entries without a name default to 群聊
    await store.setMeta(GROUPS_KEY, JSON.stringify([{ id: group.pubkey, nsec: group.nsec }]))
    const unnamed = makeClient(relay, { store, identity: joiner.identity })
    await unnamed.start()
    expect(unnamed.listGroups()).toEqual([expect.objectContaining({ id: group.pubkey, name: '群聊' })])
    unnamed.stop()
  })

  it('re-joining renames without resyncing and re-authenticates live connections', async () => {
    const relay = new MiniRelay()
    const client = makeClient(relay)
    const group = createGroup()
    await client.start()
    await client.joinGroup(group, '旧名字')
    await client.joinGroup(group, '新名字')
    await client.joinGroup(group, '')
    const empty = createGroup()
    await client.joinGroup(empty, '')
    expect(client.listGroups().map((g) => g.name).sort()).toEqual(['新名字', '群聊'])
    expect(await client.store.getMeta(PROFILE_NAME_KEY)).toBeUndefined()
    expect(await client.myName()).toBe('')
    await client.setMyName('  Me  ')
    expect(await client.myName()).toBe('Me')
    client.stop()
  })

  it('invite links carry the group across clients', async () => {
    const relay = new MiniRelay()
    const owner = makeClient(relay)
    const group = await owner.createGroup('读书会')
    await owner.start()
    const link = groupInviteLink('https://friday.app', group, '读书会', ['wss://mini'])
    const invite = parseGroupInvite(link)!
    expect(invite.group.pubkey).toBe(group.pubkey)

    const guest = makeClient(relay)
    const got = nextGroupMessage(guest)
    await guest.start()
    await guest.joinGroup(groupFromSecretKey(invite.group.secretKey), invite.name)
    await owner.setMyName('馆长')
    await owner.send(group.pubkey, '开始营业')
    expect(await got).toMatchObject({ text: '开始营业', senderName: '馆长' })
    expect(owner.listGroups()[0]).toMatchObject({ id: group.pubkey, name: '读书会' })
    owner.stop()
    guest.stop()
  })

  it('group secrets are never exposed to non-members', async () => {
    const relay = new MiniRelay()
    const alice = makeClient(relay)
    const group = createGroup()
    await alice.start()
    await alice.joinGroup(group, '私密群')
    await alice.send(group.pubkey, '秘密')

    const outsider = makeClient(relay)
    await outsider.start()
    const seen: ChatMessage[] = []
    outsider.on('message', (m) => seen.push(m))
    await vi.waitFor(() => expect(outsider.pool.relays[0]!.authenticated).toBe(true))
    expect(seen).toEqual([])
    alice.stop()
    outsider.stop()
  })
})
