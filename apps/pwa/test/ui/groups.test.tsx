import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { absent, click, fill, gone, one, press, see } from './canvas'
import { app, deferred, fakeDirect, leave, leavePersonalMode, personalMode, publish, stubFetch, type FakeDirect } from './fixture'
import { groupSessionSummary, type GroupSummary } from '../../src/groups'

const friday = { id: 'default', name: 'Friday', gender: '', persona: '', model: 'm' }
const alice = 'a'.repeat(64)
const groupId = 'b'.repeat(64)
const now = 1700000000000
let direct: FakeDirect
let http: ReturnType<typeof vi.fn<typeof fetch>>
let created: GroupSummary | undefined
let messages: Record<string, unknown>[]
let items: Record<string, unknown>[]
let readMarked = false
let createFails = false
let sendFails = false
let createGate: ReturnType<typeof deferred<void>> | undefined

const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body ?? '{}'))

beforeEach(() => {
  direct = fakeDirect()
  created = undefined
  messages = []
  items = []
  readMarked = false
  createFails = false
  sendFails = false
  createGate = undefined
  http = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    const body = bodyOf(init)
    if (url === '/local/v1/state') return Response.json({ sessions: true, agents: [friday], history: {} })
    if (url === '/local/v1/sessions') return Response.json({ items })
    if (url === '/local/v1/groups') {
      if (body.op === 'create') {
        if (createGate) await createGate.promise
        if (createFails) return Response.json({ error: 'x' }, { status: 400 })
        created = {
          id: groupId,
          title: body.title,
          members: [
            { id: 'owner', name: 'YAMI', kind: 'human', role: 'owner' },
            ...body.members.map((member: { id: string; name: string; kind: string }) => ({
              ...member,
              role: 'participant',
            })),
          ],
          unread: 1,
          lastMessage: '@Friday 你好',
          lastAt: now + 2000,
          createdAt: now,
          updatedAt: now,
        }
        messages = [
          {
            id: 'm1',
            groupId,
            senderId: 'owner',
            senderName: 'YAMI',
            senderKind: 'human',
            role: 'user',
            text: '@Friday 你好',
            urgent: true,
            at: now,
          },
          {
            id: 'm2',
            groupId,
            senderId: 'default',
            senderName: 'Friday',
            senderKind: 'agent',
            role: 'assistant',
            text: '收到',
            at: now + 1000,
          },
          {
            id: 'm3',
            groupId,
            senderId: alice,
            senderName: 'Alice',
            senderKind: 'human',
            role: 'user',
            text: '大家好',
            at: now + 2000,
          },
        ]
        items = [groupSessionSummary(created)]
        return Response.json({ group: created, invite: 'http://localhost/#/join?k=nsec1test' })
      }
      if (body.op === 'list') {
        return Response.json({ groups: created ? [{ ...created, unread: readMarked ? 0 : 1 }] : [] })
      }
      if (body.op === 'read') return Response.json({ messages })
      if (body.op === 'markRead') {
        readMarked = true
        if (created) items = [groupSessionSummary({ ...created, unread: 0 })]
        return Response.json({ ok: true })
      }
      if (body.op === 'send') {
        if (sendFails) {
          sendFails = false
          return Response.json({ error: 'x' }, { status: 503 })
        }
        const message = {
          id: 'sent' + messages.length,
          groupId: body.group,
          senderId: 'owner',
          senderName: 'YAMI',
          senderKind: 'human',
          role: 'user',
          text: body.text,
          at: now + 5000 + messages.length,
        }
        messages = [...messages, message]
        return Response.json({ ok: true, message })
      }
      if (body.op === 'rename') {
        created = { ...created!, title: body.title }
        items = [groupSessionSummary(created)]
        return Response.json({ group: created })
      }
    }
    throw new Error('unexpected request ' + url)
  })
  stubFetch(http)
})

afterEach(() => {
  leave()
  leavePersonalMode()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function boot() {
  personalMode()
  const shell = app(direct)
  await vi.waitFor(() => expect(shell.chat.value).toBeDefined())
  publish(direct, [{ pubkey: alice, name: 'Alice', messages: [], request: false, unread: 0 }])
  await vi.waitFor(() => expect(shell.chat.value?.snapshot.value.peers).toHaveLength(1))
  return shell
}

it('creates a group, opens the group view, sends messages and renames it', async () => {
  const shell = await boot()
  await click('新建群聊')
  await see('选择联系人和 Being，创建一个群聊。')
  await fill('群标题', '读书会')
  await (await one('checkbox', /^Friday，Being$/)).click()
  await (await one('checkbox', /^Alice，联系人$/)).click()
  await see('已选：Friday、Alice')
  await (await one('checkbox', /^Alice，联系人$/)).click()
  await see('已选：Friday')
  await (await one('checkbox', /^Alice，联系人$/)).click()
  createFails = true
  await click('创建群聊')
  await see('无法创建群聊，请检查标题和成员。')
  createFails = false
  createGate = deferred<void>()
  await click('创建群聊')
  await see('创建中…')
  createGate.resolve()
  await see('群聊已创建：读书会')
  await see('http://localhost/#/join?k=nsec1test')
  await click('进入群聊')
  await vi.waitFor(() => expect(shell.chat.value?.selectedUnified.value?.id).toBe('group:' + groupId))
  await see(/成员：YAMI、Friday、Alice/)
  await see('@Friday 你好')
  await see('收到')
  await see('大家好')
  await see('YAMI · 紧急')
  await gone('你 → Friday')
  await gone('Friday → 你')
  await absent('button', '停止')
  messages = [
    ...messages,
    {
      id: 'm4',
      groupId,
      senderId: alice,
      senderName: 'Alice',
      senderKind: 'human',
      role: 'user',
      text: '另一窗口的消息',
      at: now + 3000,
    },
  ]
  window.dispatchEvent(new Event('focus'))
  await see('另一窗口的消息')
  sendFails = true
  await fill('消息', '失败的消息')
  await press('{Enter}')
  await see('发送失败')
  await fill('消息', '群消息')
  await press('{Enter}')
  await see('群消息')
  expect(http).toHaveBeenCalledWith(
    '/local/v1/groups',
    expect.objectContaining({ body: JSON.stringify({ op: 'send', group: groupId, text: '群消息' }) }),
  )
  await click('重命名')
  await fill('会话名称', '新群名')
  await click('保存')
  await see('新群名')
  expect(http).toHaveBeenCalledWith(
    '/local/v1/groups',
    expect.objectContaining({ body: JSON.stringify({ op: 'rename', group: groupId, title: '新群名' }) }),
  )
})

it('opens the group dialog from the new chat dialog', async () => {
  await boot()
  await click('新建聊天')
  await click('新建群聊')
  await see('选择联系人和 Being，创建一个群聊。')
  await fill('群标题', '项目群')
  await (await one('checkbox', /^Friday，Being$/)).click()
  await click('创建群聊')
  await see('群聊已创建：项目群')
  await see('http://localhost/#/join?k=nsec1test')
})
