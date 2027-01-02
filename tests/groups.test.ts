import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { KIND_GIFT_WRAP } from '../packages/schema/src/index'
import {
  createGroup,
  createIdentity,
  finalizeEvent,
  groupInviteLink,
  parseGroupInvite,
  RelayClient,
  sealGroupMessage,
  type GroupKey,
} from '../packages/core/src/index'
import { startChat } from '../server/host'
import type { PersonalOptions } from '../server/personal'

const token = randomUUID()
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const clean: (() => unknown)[] = []
afterEach(async () => {
  while (clean.length) await clean.pop()!()
})
async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise((resolve) => server.close(resolve))
  return port
}
async function start(extraEnv: Record<string, string> = {}, options: PersonalOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'friday-groups-'))
  clean.push(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'web'))
  await writeFile(join(root, 'web', 'index.html'), '<html><head></head></html>')
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port
  const relay = 'ws://127.0.0.1:' + port + '/relay'
  const host = await startChat(
    {
      FRIDAY_PERSONAL: '1',
      PORT: String(port),
      FRIDAY_CHAT_ORIGIN: base,
      FRIDAY_DB: join(root, 'data', 'messages.db'),
      ...extraEnv,
    },
    join(root, 'web'),
    { beingHome: root, binding: { owner: digest(token) }, ...options },
  )
  clean.push(() => host.close())
  const post = async (body: unknown) =>
    fetch(base + '/local/v1/groups', {
      method: 'POST',
      headers: { origin: base, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const ask = async (body: object) => {
    const response = await post(body)
    expect(response.status).toBe(200)
    return response.json()
  }
  return { root, base, relay, post, ask }
}
async function publish(relay: string, event: Parameters<RelayClient['publish']>[0]) {
  const client = new RelayClient(relay, { publishTimeoutMs: 1000 })
  client.connect()
  const result = await client.publish(event)
  client.close()
  expect(result.ok).toBe(true)
}
async function sendExternal(
  relay: string,
  group: GroupKey,
  name: string,
  text: string,
  createdAt = Math.floor(Date.now() / 1000),
) {
  const identity = createIdentity().identity
  const sealed = sealGroupMessage(identity, group.pubkey, name, { text }, { createdAt })
  await publish(relay, sealed.wraps[0]!.event)
  return identity
}

test('creates groups with encrypted storage, invite links, summaries and member roles', async () => {
  const host = await start()
  expect(await host.ask({ op: 'list' })).toEqual({ groups: [] })
  const created = await host.ask({
    op: 'create',
    title: '读书会',
    members: [
      { id: 'default', name: 'Friday', kind: 'being' },
      { id: 'ann', name: 'Ann', kind: 'human', address: 'npub-ann' },
      { id: 'remote', name: 'Remote', kind: 'being' },
      { id: 'watcher', name: 'Watcher', kind: 'being', role: 'observer' },
    ],
  })
  expect(created.group).toMatchObject({
    title: '读书会',
    unread: 0,
    lastMessage: '',
    lastAt: 0,
    members: [
      { id: 'owner', name: 'Owner', kind: 'human', role: 'owner' },
      { id: 'default', name: 'Friday', kind: 'being', role: 'participant' },
      { id: 'ann', name: 'Ann', kind: 'human', role: 'participant', address: 'npub-ann' },
      { id: 'remote', name: 'Remote', kind: 'being', role: 'participant' },
      { id: 'watcher', name: 'Watcher', kind: 'being', role: 'observer' },
    ],
  })
  expect(created.group.id).toMatch(/^[0-9a-f]{64}$/)
  const invite = parseGroupInvite(created.invite)
  expect(invite?.group.pubkey).toBe(created.group.id)
  expect(invite?.name).toBe('读书会')
  expect(invite?.relays).toEqual([host.relay])
  expect(await host.ask({ op: 'list' })).toEqual({ groups: [created.group] })
  const sessionsResponse = await fetch(host.base + '/local/v1/sessions', {
    method: 'POST',
    headers: { origin: host.base, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'list' }),
  })
  expect(sessionsResponse.status).toBe(200)
  expect((await sessionsResponse.json()).items).toContainEqual(
    expect.objectContaining({
      id: 'group:' + created.group.id,
      kind: 'group',
      title: '读书会',
      unread: 0,
      lastMessage: '',
      status: 'idle',
      participants: expect.arrayContaining([
        { kind: 'human', id: 'owner', name: 'Owner', principalId: 'owner' },
        { kind: 'agent', id: 'default', name: 'Friday', principalId: 'default' },
      ]),
      members: expect.arrayContaining([
        { actorId: 'owner', role: 'participant' },
        { actorId: 'watcher', role: 'observer' },
      ]),
    }),
  )
  expect(await host.ask({ op: 'read', group: created.group.id })).toEqual({ messages: [] })
  expect(await host.ask({ op: 'markRead', group: created.group.id })).toEqual({ ok: true })

  const db = new DatabaseSync(join(host.root, 'data', 'agent.db'))
  try {
    const row = db.prepare('SELECT payload FROM groups WHERE id=?').get(created.group.id) as {
      payload: Uint8Array
    }
    expect(Buffer.from(row.payload).toString('utf8')).not.toContain('读书会')
  } finally {
    db.close()
  }
})

test('sends owner and local Being messages, marks urgent mentions and tracks unread', async () => {
  const host = await start()
  const created = await host.ask({
    op: 'create',
    title: '项目群',
    members: [
      { id: 'default', name: 'Friday', kind: 'being' },
      { id: 'ann', name: 'Ann', kind: 'human' },
      { id: 'watcher', name: 'Watcher', kind: 'being', role: 'observer' },
    ],
  })
  const group = created.group.id
  const first = await host.ask({ op: 'send', group, text: '@Friday 看一下' })
  expect(first).toMatchObject({
    ok: true,
    message: {
      groupId: group,
      senderId: 'owner',
      senderName: 'Owner',
      senderKind: 'human',
      role: 'user',
      text: '@Friday 看一下',
      urgent: true,
    },
  })
  const reply = await host.ask({ op: 'send', group, sender: 'default', text: '好的' })
  expect(reply.message).toMatchObject({
    senderId: 'default',
    senderName: 'Friday',
    senderKind: 'agent',
    role: 'assistant',
    text: '好的',
  })
  expect(reply.message.urgent).toBeUndefined()
  expect((await host.ask({ op: 'send', group, text: '@Watcher 在吗' })).message.urgent).toBeUndefined()
  expect(await host.ask({ op: 'list' })).toMatchObject({
    groups: [{ id: group, unread: 1, lastMessage: '@Watcher 在吗' }],
  })
  expect(await host.ask({ op: 'markRead', group })).toEqual({ ok: true })
  expect(await host.ask({ op: 'list' })).toMatchObject({ groups: [{ unread: 0 }] })
  expect(await host.ask({ op: 'markRead', group })).toEqual({ ok: true })

  const later = Math.floor(Date.now() / 1000) + 10
  const announce = await sendExternal(host.relay, parseGroupInvite(created.invite)!.group, 'Ann', '@Friday 外部消息', later)
  const unnamed = await sendExternal(host.relay, parseGroupInvite(created.invite)!.group, '', '无名', later + 1)
  const messages = (await host.ask({ op: 'read', group })).messages
  expect(messages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        senderId: announce.pubkey,
        senderName: 'Ann',
        senderKind: 'human',
        role: 'user',
        text: '@Friday 外部消息',
        urgent: true,
      }),
      expect.objectContaining({
        senderId: unnamed.pubkey,
        senderName: unnamed.pubkey,
        text: '无名',
      }),
    ]),
  )
  expect(await host.ask({ op: 'read', group })).toEqual({ messages })
  expect((await host.ask({ op: 'list' })).groups[0].unread).toBe(2)

  // A malformed group wrap is ignored by the relay sync.
  await publish(
    host.relay,
    finalizeEvent(
      {
        kind: KIND_GIFT_WRAP,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', group]],
        content: 'not-a-wrap',
      },
      createIdentity().identity.secretKey,
    ),
  )
  expect((await host.ask({ op: 'read', group })).messages).toHaveLength(messages.length)
})

test('validates send permissions and requests', async () => {
  const host = await start()
  const created = await host.ask({
    op: 'create',
    title: '权限群',
    members: [
      { id: 'default', name: 'Friday', kind: 'being' },
      { id: 'ann', name: 'Ann', kind: 'human' },
      { id: 'watcher', name: 'Watcher', kind: 'being', role: 'observer' },
    ],
  })
  const group = created.group.id
  expect((await host.post({ op: 'send', group, sender: 'watcher', text: 'hi' })).status).toBe(403)
  expect((await host.post({ op: 'send', group, sender: 'ann', text: 'hi' })).status).toBe(400)
  expect((await host.post({ op: 'send', group, sender: 'ghost', text: 'hi' })).status).toBe(400)
  expect((await host.post({ op: 'send', group: 'a'.repeat(64), text: 'hi' })).status).toBe(404)
  for (const invalid of [
    {},
    { op: 'create', title: '', members: [] },
    { op: 'create', title: '群', members: [], extra: true },
    { op: 'create', title: '群', members: [{ id: 'owner', name: 'Me', kind: 'human' }] },
    {
      op: 'create',
      title: '群',
      members: [
        { id: 'x', name: 'X', kind: 'human' },
        { id: 'x', name: 'Y', kind: 'human' },
      ],
    },
    { op: 'create', title: '群', members: [{ id: 'x', name: 'X', kind: 'robot' }] },
    { op: 'send', group, text: '' },
    { op: 'send', group: 'bad', text: 'hi' },
    { op: 'read', group: 'bad' },
    { op: 'markRead', group: 'bad' },
    { op: 'rename', group, title: ' ' },
    { op: 'members', action: 'other', group },
    { op: 'unknown' },
  ])
    expect((await host.post(invalid)).status, JSON.stringify(invalid)).toBe(400)
})

test('renames, invites, manages members and joins external invites', async () => {
  const host = await start()
  const created = await host.ask({
    op: 'create',
    title: '旧标题',
    members: [{ id: 'ann', name: 'Ann', kind: 'human' }],
  })
  const group = created.group.id
  expect((await host.ask({ op: 'rename', group, title: '新标题' })).group.title).toBe('新标题')
  const invited = parseGroupInvite((await host.ask({ op: 'invite', group })).invite)
  expect(invited?.name).toBe('新标题')
  expect((await host.post({ op: 'rename', group: 'b'.repeat(64), title: 'x' })).status).toBe(404)
  expect((await host.post({ op: 'members', action: 'add', group, member: { id: 'owner', name: 'Me', kind: 'human' } })).status).toBe(400)
  expect((await host.post({ op: 'members', action: 'add', group, member: { id: 'ann', name: 'Ann', kind: 'human' } })).status).toBe(400)
  const added = await host.ask({
    op: 'members',
    action: 'add',
    group,
    member: { id: 'default', name: 'Friday', kind: 'being' },
  })
  expect(added.group.members).toContainEqual({ id: 'default', name: 'Friday', kind: 'being', role: 'participant' })
  expect((await host.ask({ op: 'send', group, sender: 'default', text: '在' })).ok).toBe(true)
  await host.ask({ op: 'members', action: 'role', group, id: 'default', role: 'observer' })
  expect((await host.post({ op: 'send', group, sender: 'default', text: '只读' })).status).toBe(403)
  await host.ask({ op: 'members', action: 'role', group, id: 'default', role: 'participant' })
  expect((await host.ask({ op: 'send', group, sender: 'default', text: '回来' })).ok).toBe(true)
  await host.ask({ op: 'members', action: 'remove', group, id: 'default' })
  expect((await host.post({ op: 'send', group, sender: 'default', text: '走了' })).status).toBe(400)
  expect((await host.post({ op: 'members', action: 'remove', group, id: 'owner' })).status).toBe(400)
  expect((await host.post({ op: 'members', action: 'role', group, id: 'owner', role: 'observer' })).status).toBe(400)
  expect((await host.post({ op: 'members', action: 'remove', group, id: 'ghost' })).status).toBe(404)
  expect((await host.post({ op: 'members', action: 'role', group, id: 'ghost', role: 'observer' })).status).toBe(404)

  expect((await host.post({ op: 'join', link: 'not-a-link' })).status).toBe(400)
  const external = createGroup()
  const unnamed = createGroup()
  await sendExternal(host.relay, external, 'Bob', '外部消息')
  const joined = await host.ask({
    op: 'join',
    link: groupInviteLink(host.base, external, '外部群', [host.relay]),
  })
  expect(joined.group).toMatchObject({ id: external.pubkey, title: '外部群', unread: 1 })
  expect(joined.group.members).toEqual([{ id: 'owner', name: 'Owner', kind: 'human', role: 'owner' }])
  expect(await host.ask({ op: 'join', link: groupInviteLink(host.base, external, '改名', [host.relay]) })).toEqual({
    group: joined.group,
  })
  const untitled = await host.ask({
    op: 'join',
    link: groupInviteLink(host.base, unnamed, '', [host.relay]),
  })
  expect(untitled.group.title).toBe('群聊')
})

test('keeps serving stored groups when the relay cannot be reached', async () => {
  const host = await start({ FRIDAY_RELAY: 'ws://127.0.0.1:1/relay' })
  const created = await host.ask({
    op: 'create',
    title: '离线群',
    members: [{ id: 'ann', name: 'Ann', kind: 'human' }],
  })
  expect(await host.ask({ op: 'list' })).toEqual({ groups: [created.group] })
  expect(await host.ask({ op: 'read', group: created.group.id })).toEqual({ messages: [] })
})


test('notifies the GroupBridge for stored messages including urgent mentions', async () => {
  const notices: { title: string; text?: string; urgent?: true }[] = []
  const host = await start(
    {},
    {
      groupBridge: {
        notify(group, message) {
          notices.push({ title: group.title, ...(message && { text: message.text, ...(message.urgent && { urgent: true }) }) })
        },
      },
    },
  )
  const created = await host.ask({
    op: 'create',
    title: '桥接群',
    members: [{ id: 'default', name: 'Friday', kind: 'being' }],
  })
  await host.ask({ op: 'send', group: created.group.id, text: '@Friday 请回复' })
  await host.ask({ op: 'send', group: created.group.id, sender: 'default', text: '收到' })
  await sendExternal(
    host.relay,
    parseGroupInvite(created.invite)!.group,
    'Ann',
    '@Friday 外部',
    Math.floor(Date.now() / 1000) + 10,
  )
  await host.ask({ op: 'read', group: created.group.id })
  const sessionsResponse = await fetch(host.base + '/local/v1/sessions', {
    method: 'POST',
    headers: { origin: host.base, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'list' }),
  })
  expect(sessionsResponse.status).toBe(200)
  expect(notices).toEqual([
    { title: '桥接群', text: '@Friday 请回复', urgent: true },
    { title: '桥接群', text: '收到' },
    { title: '桥接群', text: '@Friday 外部', urgent: true },
  ])
})


test('uses the current owner name for new and existing groups and messages', async () => {
  const host = await start()
  const old = await host.ask({
    op: 'create',
    title: '旧群',
    members: [{ id: 'ann', name: 'Ann', kind: 'human' }],
  })
  expect(old.group.members[0]).toMatchObject({ id: 'owner', name: 'Owner' })
  expect((await host.ask({ op: 'send', group: old.group.id, text: '旧消息' })).message.senderName).toBe('Owner')
  const response = await fetch(host.base + '/local/v1/organization', {
    method: 'POST',
    headers: { origin: host.base, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'list', owner: { key: 'a'.repeat(64), name: 'YAMI' } }),
  })
  expect(response.status).toBe(200)
  expect((await host.ask({ op: 'list' })).groups[0].members[0]).toMatchObject({
    id: 'owner',
    name: 'YAMI',
  })
  expect((await host.ask({ op: 'read', group: old.group.id })).messages[0]).toMatchObject({
    senderId: 'owner',
    senderName: 'YAMI',
  })
  expect((await host.ask({ op: 'send', group: old.group.id, text: '新消息' })).message.senderName).toBe('YAMI')
  expect((await host.ask({ op: 'create', title: '新群', members: [] })).group.members[0]).toMatchObject({
    id: 'owner',
    name: 'YAMI',
  })
  const external = createGroup()
  const joined = await host.ask({
    op: 'join',
    link: groupInviteLink(host.base, external, '外部群', [host.relay]),
  })
  expect(joined.group.members[0]).toMatchObject({ id: 'owner', name: 'YAMI' })
})


test('serializes concurrent relay syncs for the same group', async () => {
  const notices: string[] = []
  const host = await start(
    {},
    {
      groupBridge: {
        notify(_group, message) {
          if (message) notices.push(message.id)
        },
      },
    },
  )
  const created = await host.ask({
    op: 'create',
    title: '并发群',
    members: [{ id: 'default', name: 'Friday', kind: 'being' }],
  })
  await sendExternal(
    host.relay,
    parseGroupInvite(created.invite)!.group,
    'Ann',
    '并发消息',
    Math.floor(Date.now() / 1000) + 10,
  )
  const [read, list] = await Promise.all([
    host.ask({ op: 'read', group: created.group.id }),
    host.ask({ op: 'list' }),
  ])
  expect(read.messages).toHaveLength(1)
  expect(read.messages[0]).toMatchObject({ text: '并发消息', senderName: 'Ann' })
  expect(list.groups[0]).toMatchObject({ lastMessage: '并发消息', unread: 1 })
  expect(notices).toHaveLength(1)
})
