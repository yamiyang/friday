import { createHash, randomUUID } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, statSync } from 'node:fs'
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
import { httpGroupBridge, groupPlugin } from '@kinyo/being'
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
    { beingHome: root, binding: { owner: digest(token) }, groupsSyncTtlMs: 0, ...options },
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
async function waitFor(check: () => Promise<boolean>, timeout = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  throw Error('TIMEOUT')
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
  await waitFor(async () => {
    const current = (await host.ask({ op: 'read', group })).messages as { text: string }[]
    return current.some((message) => message.text === '@Friday 外部消息') && current.some((message) => message.text === '无名')
  })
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
  await new Promise((resolve) => setTimeout(resolve, 200))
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
  await waitFor(async () => notices.some((notice) => notice.text === '@Friday 外部'))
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
  await Promise.all([
    host.ask({ op: 'read', group: created.group.id }),
    host.ask({ op: 'list' }),
  ])
  await waitFor(async () => (await host.ask({ op: 'read', group: created.group.id })).messages.length === 1)
  const read = await host.ask({ op: 'read', group: created.group.id })
  const list = await host.ask({ op: 'list' })
  expect(read.messages).toHaveLength(1)
  expect(read.messages[0]).toMatchObject({ text: '并发消息', senderName: 'Ann' })
  expect(list.groups[0]).toMatchObject({ lastMessage: '并发消息', unread: 1 })
  expect(notices).toHaveLength(1)
  const secret = readFileSync(join(host.root, 'data', 'group-bridge.secret'), 'utf8')
  const pending = await fetch(host.base + '/local/v1/group-bridge/pending', {
    headers: { authorization: 'Bearer ' + secret },
  })
  expect(pending.status).toBe(200)
})


test('serves the Being HTTP group bridge with the 0600 secret and compatible fields', async () => {
  const host = await start({ FRIDAY_BEING_GROUP_BRIDGE_BEING: 'Friday' })
  const secretPath = join(host.root, 'data', 'group-bridge.secret')
  const secret = (await import('node:fs')).readFileSync(secretPath, 'utf8')
  expect(statSync(secretPath).mode & 0o777).toBe(0o600)
  const bridgeURL = host.base + '/local/v1/group-bridge'
  const bridgeFetch = (path: string, init?: RequestInit) =>
    fetch(bridgeURL + path, {
      ...init,
      headers: {
        authorization: 'Bearer ' + secret,
        'content-type': 'application/json',
        ...(init?.headers ?? {}),
      },
    })
  expect((await bridgeFetch('/pending')).status).toBe(503)
  expect((await fetch(bridgeURL + '/pending', { headers: { authorization: 'Bearer wrong' } })).status).toBe(401)
  await host.ask({ op: 'list' })
  expect((await bridgeFetch('/pending')).status).toBe(200)
  const transport = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const response = await fetch(url, init)
    return { ok: response.ok, json: () => response.json() }
  }
  const bridge = httpGroupBridge({ baseURL: bridgeURL, token: secret, transport })

  const created = await host.ask({
    op: 'create',
    title: '桥接群',
    members: [
      { id: 'default', name: 'Friday', kind: 'being' },
      { id: 'ann', name: 'Ann', kind: 'human' },
      { id: 'watcher', name: 'Watcher', kind: 'being', role: 'observer' },
    ],
  })
  const groupId = created.group.id
  await host.ask({ op: 'send', group: groupId, text: '大家好' })
  const pending = await bridge.pending()
  expect(pending).toHaveLength(1)
  expect(pending[0]).toMatchObject({
    unread: 1,
    mentionsSelf: false,
    group: {
      id: groupId,
      title: '桥接群',
      members: [
        { id: 'owner', name: 'Owner', kind: 'human', role: 'observer' },
        { id: 'Friday', name: 'Friday', kind: 'agent', role: 'participant' },
        { id: 'ann', name: 'Ann', kind: 'human', role: 'participant' },
        { id: 'Watcher', name: 'Watcher', kind: 'agent', role: 'observer' },
      ],
    },
  })
  expect(pending[0]!.messages[0]).toMatchObject({
    group: groupId,
    senderId: 'owner',
    senderName: 'Owner',
    senderKind: 'human',
    text: '大家好',
  })
  await host.ask({ op: 'send', group: groupId, text: '@Friday 请回复' })
  const urgent = await bridge.pending()
  expect(urgent[0]).toMatchObject({ unread: 2, mentionsSelf: true })
  expect(urgent[0]!.messages.at(-1)!.mentions).toEqual(['Friday'])
  const page = await bridge.read(groupId)
  expect(page.nextBefore).toBeNull()
  expect(page.messages).toHaveLength(2)
  expect(await bridge.pending()).toEqual([])
  const reply = await bridge.send(groupId, '收到')
  expect(reply).toMatchObject({
    group: groupId,
    senderId: 'Friday',
    senderName: 'Friday',
    senderKind: 'agent',
    text: '收到',
  })
  const messages = (await host.ask({ op: 'read', group: groupId })).messages
  expect(messages.at(-1)).toMatchObject({ senderId: 'default', senderName: 'Friday', text: '收到' })
  expect((await host.ask({ op: 'list' })).groups[0]).toMatchObject({ unread: 1, lastMessage: '收到' })
  expect(await bridge.members(groupId)).toMatchObject({ id: groupId, title: '桥接群' })

  expect((await bridge.members('group:' + groupId)).id).toBe(groupId)
  expect((await bridge.read('group:' + groupId)).group.id).toBe(groupId)
  const prefixedReply = await bridge.send('group:' + groupId, '前缀发送')
  expect(prefixedReply).toMatchObject({ group: groupId, senderId: 'Friday', text: '前缀发送' })
  const added = await bridge.add('group:' + groupId, 'bob')
  expect(added.members).toContainEqual({ id: 'bob', name: 'bob', kind: 'human', role: 'participant' })
  expect(await bridge.add(groupId, 'bob')).toEqual(added)
  expect(await bridge.add(groupId, 'owner')).toEqual(added)
  const made = await bridge.create('新群', ['bob', 'owner', 'Friday', 'bob', 'default'])
  expect(made).toMatchObject({ title: '新群' })
  expect(made.members.map((member) => [member.id, member.kind])).toEqual([
    ['owner', 'human'],
    ['Friday', 'agent'],
    ['bob', 'human'],
    ['default', 'agent'],
  ])
  expect((await bridge.read(made.id)).messages).toEqual([])
  expect(await bridge.pending()).toEqual([])

  const observer = await host.ask({
    op: 'create',
    title: '观察群',
    members: [
      { id: 'default', name: 'Friday', kind: 'being', role: 'observer' },
      { id: 'ann', name: 'Ann', kind: 'human' },
    ],
  })
  await host.ask({ op: 'send', group: observer.group.id, text: '@Friday 只看' })
  expect(await bridge.pending()).toEqual([])
  expect(await bridge.read(observer.group.id)).toMatchObject({ messages: [expect.objectContaining({ text: '@Friday 只看' })] })
  await expect(bridge.send(observer.group.id, '不能发')).rejects.toThrow('UNAVAILABLE')
  const noBeing = await host.ask({
    op: 'create',
    title: '无 Being 群',
    members: [{ id: 'ann', name: 'Ann', kind: 'human' }],
  })
  expect(await bridge.pending()).toEqual([])
  await expect(bridge.read(noBeing.group.id)).rejects.toThrow('UNAVAILABLE')
  await expect(bridge.send(noBeing.group.id, 'hi')).rejects.toThrow('UNAVAILABLE')
  await expect(bridge.members(noBeing.group.id)).rejects.toThrow('UNAVAILABLE')
  await expect(bridge.add(noBeing.group.id, 'Friday')).rejects.toThrow('UNAVAILABLE')
  await expect(bridge.members('a'.repeat(64))).rejects.toThrow('UNAVAILABLE')

  expect((await bridgeFetch('/groups', { method: 'POST', body: JSON.stringify({ title: 1, members: [] }) })).status).toBe(400)
  expect((await bridgeFetch('/groups/' + groupId + '/members', { method: 'POST', body: JSON.stringify({ member: '' }) })).status).toBe(400)
  expect((await bridgeFetch('/groups/' + groupId + '/messages', { method: 'POST', body: JSON.stringify({ text: ' ' }) })).status).toBe(400)
  expect((await bridgeFetch('/nope')).status).toBe(404)
  expect((await bridgeFetch('/groups', { method: 'PUT' })).status).toBe(404)

  const tools = groupPlugin(bridge, {
    being: { id: 'Friday', name: 'Friday' },
    sessions: {
      get: () => undefined,
      ensure: () => {},
      updateMeta: () => {},
      record: () => ({}),
      read: () => {},
    } as never,
  }).tools.tools.map((tool) => tool.name)
  expect(tools).toEqual(['group.create', 'group.add', 'group.send', 'group.read', 'group.members'])
})


test('bridge matches a Being member by id and ingests older relay messages', async () => {
  const host = await start({ FRIDAY_BEING_GROUP_BRIDGE_BEING: 'Friday' })
  const secret = (await import('node:fs')).readFileSync(join(host.root, 'data', 'group-bridge.secret'), 'utf8')
  await host.ask({ op: 'list' })
  const transport = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const response = await fetch(url, init)
    return { ok: response.ok, json: () => response.json() }
  }
  const bridge = httpGroupBridge({ baseURL: host.base + '/local/v1/group-bridge', token: secret, transport })
  const created = await host.ask({
    op: 'create',
    title: '按 ID 匹配',
    members: [{ id: 'Friday', name: 'Friday Agent', kind: 'being' }],
  })
  await host.ask({ op: 'send', group: created.group.id, text: '新消息' })
  await sendExternal(
    host.relay,
    parseGroupInvite(created.invite)!.group,
    'Ann',
    '旧消息',
    Math.floor(Date.now() / 1000) - 60,
  )
  const page = await bridge.read(created.group.id)
  expect(page.messages.map((message) => message.text)).toEqual(['旧消息', '新消息'])
  expect(page.group.members).toContainEqual({
    id: 'Friday Agent',
    name: 'Friday Agent',
    kind: 'agent',
    role: 'participant',
  })
  await host.ask({ op: 'send', group: created.group.id, text: '@Friday Agent 你好' })
  const pending = await bridge.pending()
  expect(pending[0]).toMatchObject({ mentionsSelf: true })
  const bridgeURL = host.base + '/local/v1/group-bridge'
  const raw = (path: string, method: string, body?: string) =>
    fetch(bridgeURL + path, {
      method,
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      ...(body !== undefined && { body }),
    })
  expect((await raw('/groups/' + created.group.id + '/members', 'PUT')).status).toBe(404)
  expect((await raw('/groups/' + created.group.id + '/messages', 'PUT')).status).toBe(404)
  expect((await raw('/groups', 'POST', '{')).status).toBe(400)
  expect((await raw('/groups/' + created.group.id + '/members', 'POST', '{')).status).toBe(400)
  expect((await raw('/groups/' + created.group.id + '/messages', 'POST', '{')).status).toBe(400)
})


test('sessions list hides Being internal group sessions and keeps only the Chat group', async () => {
  const internal = 'group:' + 'c'.repeat(64)
  const sessionRuntime = {
    list: async () => ({
      items: [
        {
          session: internal,
          kind: 'group',
          title: '读书会',
          participants: [
            { kind: 'agent', id: 'Friday', name: 'Friday' },
            { kind: 'human', id: 'owner', name: 'YAMI' },
          ],
          members: [
            { actorId: 'Friday', role: 'participant' },
            { actorId: 'owner', role: 'observer' },
          ],
          lastMessage: '内部群消息',
          unread: 1,
          status: 'idle',
        },
        {
          session: 'group:legacy-prefix',
          kind: 'a2a',
          title: '读书会',
          lastMessage: '旧前缀',
          status: 'idle',
        },
      ],
    }),
    read: async () => ({ messages: [] }),
    stop: async () => true,
    interject: async () => true,
  }
  const host = await start({}, { sessionRuntime })
  const created = await host.ask({
    op: 'create',
    title: '读书会',
    members: [{ id: 'default', name: 'Friday', kind: 'being' }],
  })
  const post = (body: unknown) =>
    fetch(host.base + '/local/v1/sessions', {
      method: 'POST',
      headers: { origin: host.base, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const listed = await (await post({ op: 'list' })).json()
  const groups = listed.items.filter((item: { title: string }) => item.title === '读书会')
  expect(groups).toHaveLength(1)
  expect(groups[0].id).toBe('group:' + created.group.id)
  expect(groups[0].lastMessage).toBe('')
  expect(listed.items.some((item: { id: string }) => item.id.includes('a2a:'))).toBe(false)
  const read = await post({
    op: 'read',
    session: 'a2a:Friday:' + encodeURIComponent(internal),
  })
  expect(read.status).toBe(404)
})

test('routes group bridge requests per local Being with X-Friday-Being and being query', async () => {
  const host = await start({ FRIDAY_BEING_GROUP_BRIDGE_BEING: 'Friday' })
  const api = (path: string, body: unknown) =>
    fetch(host.base + path, {
      method: 'POST',
      headers: { origin: host.base, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const addBeing = async (name: string) => {
    const agent = { id: randomUUID(), name, gender: '', persona: '' }
    expect((await api('/local/v1/agents', { op: 'create', agent })).status).toBe(200)
    return agent
  }
  const ivy = await addBeing('Ivy')
  const leo = await addBeing('Leo')
  const mia = await addBeing('Mia')
  const watcher = await addBeing('Watcher')
  const nova = await addBeing('Nova')
  const created = await host.ask({
    op: 'create',
    title: '多 Being 群',
    members: [
      { id: 'default', name: 'Friday', kind: 'being' },
      { id: ivy.id, name: 'Ivy', kind: 'being' },
      { id: leo.id, name: 'Leo', kind: 'being' },
      { id: mia.id, name: 'Mia', kind: 'being' },
      { id: watcher.id, name: 'Watcher', kind: 'being', role: 'observer' },
      { id: 'ann', name: 'Ann', kind: 'human' },
    ],
  })
  const groupId = created.group.id
  await host.ask({ op: 'send', group: groupId, text: '大家好' })
  const secret = readFileSync(join(host.root, 'data', 'group-bridge.secret'), 'utf8')
  const bridgeURL = host.base + '/local/v1/group-bridge'
  const bridgeFor = (being?: string) =>
    httpGroupBridge({
      baseURL: bridgeURL,
      token: secret,
      transport: async (url, init) => {
        const response = await fetch(url, {
          ...init,
          headers: { ...init.headers, ...(being ? { 'X-Friday-Being': being } : {}) },
        })
        return { ok: response.ok, json: () => response.json() }
      },
    })
  const bridges = [
    ['Friday', bridgeFor()],
    ['Ivy', bridgeFor('Ivy')],
    ['Leo', bridgeFor('Leo')],
    ['Mia', bridgeFor('Mia')],
  ] as const
  for (const [name, bridge] of bridges) {
    const pending = await bridge.pending()
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ unread: 1, mentionsSelf: false })
    expect(pending[0]!.group.members.map((member) => member.id)).toContain(name)
    expect(pending[0]!.messages.map((message) => message.text)).toEqual(['大家好'])
  }
  for (const [name, bridge] of bridges) {
    const sent = await bridge.send(groupId, '我是' + name)
    expect(sent).toMatchObject({
      group: groupId,
      senderId: name,
      senderName: name,
      senderKind: 'agent',
      text: '我是' + name,
    })
  }
  const chatMessages = (await host.ask({ op: 'read', group: groupId })).messages
  expect(chatMessages.find((message: { text: string }) => message.text === '我是Friday')).toMatchObject({
    senderId: 'default',
    senderName: 'Friday',
  })
  for (const agent of [ivy, leo, mia]) {
    expect(
      chatMessages.find((message: { text: string }) => message.text === '我是' + agent.name),
    ).toMatchObject({ senderId: agent.id, senderName: agent.name })
  }
  const ivyBridge = bridgeFor('Ivy')
  await ivyBridge.read(groupId)
  expect(await ivyBridge.pending()).toEqual([])
  expect((await bridgeFor('Friday').pending())[0]!.messages.map((m) => m.text)).not.toContain('我是Friday')
  const query = await fetch(bridgeURL + '/pending?being=Ivy', {
    headers: { authorization: 'Bearer ' + secret },
  })
  expect(query.status).toBe(200)
  const byId = await fetch(bridgeURL + '/pending', {
    headers: { authorization: 'Bearer ' + secret, 'X-Friday-Being': ivy.id },
  })
  expect(byId.status).toBe(200)
  for (const request of [
    fetch(bridgeURL + '/pending', {
      headers: { authorization: 'Bearer ' + secret, 'X-Friday-Being': 'Ghost' },
    }),
    fetch(bridgeURL + '/pending?being=Ghost', {
      headers: { authorization: 'Bearer ' + secret },
    }),
  ]) {
    expect((await request).status).toBe(403)
  }
  const watcherBridge = bridgeFor('Watcher')
  expect(await watcherBridge.pending()).toEqual([])
  await expect(watcherBridge.send(groupId, '不能发')).rejects.toThrow('UNAVAILABLE')
  await expect(watcherBridge.add(groupId, 'bob')).rejects.toThrow('UNAVAILABLE')
  const novaBridge = bridgeFor('Nova')
  expect(await novaBridge.pending()).toEqual([])
  await expect(novaBridge.members(groupId)).rejects.toThrow('UNAVAILABLE')
  await expect(novaBridge.read(groupId)).rejects.toThrow('UNAVAILABLE')
  await expect(novaBridge.send(groupId, '不在群')).rejects.toThrow('UNAVAILABLE')
  const made = await bridgeFor('Ivy').create('Ivy 新群', ['bob'])
  expect(made.members.map((member) => [member.id, member.kind])).toEqual([
    ['owner', 'human'],
    ['Ivy', 'agent'],
    ['bob', 'human'],
  ])
  expect((await bridgeFor('Ivy').send(made.id, 'Ivy 建群')).senderId).toBe('Ivy')
  const added = await bridgeFor('Ivy').add(made.id, 'carol')
  expect(added.members.map((m) => m.id)).toContain('carol')
  expect((await bridgeFor('Ivy').add(made.id, 'Leo')).members).toContainEqual({
    id: 'Leo',
    name: 'Leo',
    kind: 'agent',
    role: 'participant',
  })
})


test('accepts non-ASCII Being names through query and latin1 header bytes', async () => {
  const host = await start({ FRIDAY_BEING_GROUP_BRIDGE_BEING: 'Friday' })
  const agent = { id: randomUUID(), name: 'Frija 高手', gender: '', persona: '' }
  const added = await fetch(host.base + '/local/v1/agents', {
    method: 'POST',
    headers: { origin: host.base, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'create', agent }),
  })
  expect(added.status).toBe(200)
  const created = await host.ask({
    op: 'create',
    title: '非 ASCII 群',
    members: [{ id: agent.id, name: agent.name, kind: 'being' }],
  })
  await host.ask({ op: 'send', group: created.group.id, text: '大家好' })
  const secret = readFileSync(join(host.root, 'data', 'group-bridge.secret'), 'utf8')
  const get = (path: string, headers: Record<string, string>) =>
    new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      const req = httpRequest(
        host.base + path,
        { method: 'GET', headers: { authorization: 'Bearer ' + secret, ...headers } },
        (res) => {
          let data = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => (data += chunk))
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) }))
        },
      )
      req.on('error', reject)
      req.end()
    })
  const latin = Buffer.from(agent.name, 'utf8').toString('latin1')
  const viaHeader = await get('/local/v1/group-bridge/pending', { 'X-Friday-Being': latin })
  expect(viaHeader.status).toBe(200)
  expect(viaHeader.body).toMatchObject([{ unread: 1 }])
  const viaQuery = await get(
    '/local/v1/group-bridge/pending?being=' + encodeURIComponent(agent.name),
    {},
  )
  expect(viaQuery.status).toBe(200)
  expect(viaQuery.body).toMatchObject([{ unread: 1 }])
  const invalid = await get('/local/v1/group-bridge/pending', { 'X-Friday-Being': '\xff' })
  expect(invalid.status).toBe(403)
})


test('group bridge pending returns local unread without waiting for relay syncs', async () => {
  const host = await start(
    {
      FRIDAY_BEING_GROUP_BRIDGE_BEING: 'Friday',
      FRIDAY_RELAY: 'ws://127.0.0.1:1/relay',
    },
    { groupsSyncTtlMs: 5000 },
  )
  const members = [{ id: 'default', name: 'Friday', kind: 'being' }]
  const created: { group: { id: string } }[] = []
  for (const title of ['慢中继一', '慢中继二', '慢中继三']) {
    const group = await host.ask({ op: 'create', title, members })
    await host.ask({ op: 'send', group: group.group.id, text: title + '消息' })
    created.push(group)
  }
  const secret = readFileSync(join(host.root, 'data', 'group-bridge.secret'), 'utf8')
  const pendingURL = host.base + '/local/v1/group-bridge/pending'
  const started = Date.now()
  const responses = await Promise.all(
    Array.from({ length: 8 }, () =>
      fetch(pendingURL, { headers: { authorization: 'Bearer ' + secret } }),
    ),
  )
  expect(responses.every((response) => response.status === 200)).toBe(true)
  const bodies = await Promise.all(responses.map((response) => response.json()))
  for (const body of bodies) {
    expect(body).toHaveLength(3)
    expect(body.every((item: { unread: number }) => item.unread === 1)).toBe(true)
  }
  expect(Date.now() - started).toBeLessThan(250)
  await new Promise((resolve) => setTimeout(resolve, 900))
  const cachedStarted = Date.now()
  const cached = await fetch(pendingURL, { headers: { authorization: 'Bearer ' + secret } })
  expect(cached.status).toBe(200)
  expect(Date.now() - cachedStarted).toBeLessThan(150)
  expect(await cached.json()).toHaveLength(3)
  expect(created).toHaveLength(3)
})
