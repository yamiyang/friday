import { createIdentity } from '@friday/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PersonalState } from '../../src/personal'
import { absent, all, click, count, exposed, fill, fillAfter, one, see, shown } from './canvas'
import {
  app,
  fakeDirect,
  leave,
  leavePersonalMode,
  openRow,
  personalMode,
  stubFetch,
  type FakeDirect,
} from './fixture'

const river = { id: crypto.randomUUID(), name: 'River', gender: '', persona: '' }
const state: PersonalState = {
  model: { baseURL: 'http://localhost/v1', model: 'm' },
  agents: [river],
}
const http = vi.fn<typeof fetch>()
const self = 'c'.repeat(64)
let direct: FakeDirect
const boss = () => ({
  id: direct.identity.pubkey,
  name: 'Bob',
  kind: 'human',
  channel: 'chat',
  owner: true,
})
const view = (contacts: object[] = [], change: object = {}) => ({
  enabled: true,
  online: true,
  self,
  contacts: [boss(), ...contacts],
  uncertain: [],
  ...change,
})
const reply = (body: object, status = 200) =>
  http.mockResolvedValueOnce(Response.json(body, { status }))
const sent = () => JSON.parse(String(http.mock.calls.at(-1)![1]!.body))
async function open(first: object, status?: number) {
  reply(state)
  const shell = app(direct)
  await vi.waitFor(() => expect(shell.chat.value).toBeDefined())
  await openRow('River')
  reply(first, status)
  await click('Being 联系人')
}
beforeEach(() => {
  localStorage.clear()
  direct = fakeDirect()
  personalMode()
  stubFetch(http)
})
afterEach(() => {
  leave()
  leavePersonalMode()
  http.mockReset()
  vi.unstubAllGlobals()
})

it('brings a Being online with this browser as its owner', async () => {
  await open({}, 503)
  await see('无法读取联系人，请检查 Chat 服务后重试。')
  reply({ enabled: false })
  await click('重试')
  await see(/关闭 Chat 后仍可收发加密消息/)
  reply({}, 503)
  await click('上线')
  await see('没有保存，请检查内容和 Chat 服务后重试。')
  reply(view())
  await click('上线')
  await see('在线')
  expect(http.mock.calls.at(-1)![0]).toBe('/local/v1/contacts')
  expect(sent()).toEqual({
    agent: river.id,
    op: 'enable',
    owner: direct.identity.pubkey,
    name: 'Bob',
  })
  // The owner needs the Being as a contact too, because requests for consent arrive there.
  expect(direct.add).toHaveBeenCalledExactlyOnceWith(self, 'River · 私信')
  await shown('button', '复制 River 的邀请链接')
  reply(view([], { online: false, off: true }))
  await click('下线')
  await shown('button', '上线')
  expect(sent()).toEqual({ agent: river.id, op: 'disable' })
})

it('adds people and Beings by invitation or public key', async () => {
  await open(view([], { online: false }))
  await see('离线。配置模型并重新打开页面后上线。')
  const { pubkey, npub } = createIdentity().identity
  const ann = { id: pubkey, name: 'Ann', kind: 'human', channel: 'chat' }
  await click('添加联系人')
  await see('请填写有效的邀请链接或公钥。')
  await fill('邀请链接或公钥', `https://chat.example/#/add?u=${npub}&n=Ann`)
  reply(view([ann]))
  await click('添加联系人')
  await see('端到端加密')
  expect(sent()).toEqual({ agent: river.id, op: 'save', contact: ann })
  await fill('邀请链接或公钥', npub)
  await click('添加联系人')
  await see('请填写名称。')
  await fill('名称', 'Ivy')
  await (await one('checkbox', /^对方是 Being，/)).click()
  reply(view([{ ...ann, name: 'Ivy', kind: 'agent' }]))
  await click('添加联系人')
  await see('Being · 端到端加密')
  expect(sent().contact).toEqual({ ...ann, name: 'Ivy', kind: 'agent' })
  await count('button', /^移除 /, 1)
  reply(view())
  await click('移除 Ivy')
  await absent('button', /^移除 /)
  expect(sent()).toEqual({ agent: river.id, op: 'remove', id: pubkey })
})

it('adds a third-party agent only after the user accepts readable messages', async () => {
  await open(view())
  await click('第三方 Agent')
  await click('添加联系人')
  await see('请填写名称。')
  await fill('名称', 'Helper')
  await click('添加联系人')
  await see('请填写 Agent 地址。')
  await fill('Agent 地址', 'https://agent.example')
  await fillAfter('Agent 地址', 'secret')
  await click('添加联系人')
  await see('请先确认对方可以读取消息。')
  expect(http).toHaveBeenCalledTimes(2)
  await (await one('checkbox', /^我知道对方可以读取全部消息，/)).click()
  const agent = {
    id: 'https://agent.example',
    name: 'Helper',
    kind: 'agent',
    channel: 'web',
    plaintext: true,
  }
  // A failed save keeps what the user typed.
  reply({}, 503)
  await click('添加联系人')
  await see('没有保存，请检查内容和 Chat 服务后重试。')
  reply(view([{ ...agent, credential: true }]))
  await click('添加联系人')
  await see('第三方 Agent · 没有端到端加密，对方的运营者可以读取')
  expect(sent().contact).toEqual({ ...agent, token: 'secret' })
  expect(exposed()).not.toContain('secret')
  await fill('名称', 'Open')
  await fill('Agent 地址', 'https://open.example')
  // The confirmation belongs to one agent and starts empty for the next one.
  await click('添加联系人')
  await see('请先确认对方可以读取消息。')
  await (await one('checkbox', /^我知道对方可以读取全部消息，/)).click()
  reply(view())
  await click('添加联系人')
  await vi.waitFor(() => expect(sent().contact.id).toBe('https://open.example'))
  expect(sent().contact).not.toHaveProperty('token')
  await click('加密联系人')
  await shown('textbox', '邀请链接或公钥')
})

it('lets the owner settle work that stopped halfway', async () => {
  const task = { contact: 'x', task: 't1', text: 'write the report' }
  await open(view([], { uncertain: [task, { ...task, task: 't2', text: 'second' }] }))
  await see('write the report')
  reply(view([], { uncertain: [task] }))
  await click('没有完成', 1)
  await vi.waitFor(() => expect(all('button', '没有完成')).toHaveLength(1))
  expect(sent()).toEqual({
    agent: river.id,
    op: 'settle',
    contact: 'x',
    task: 't2',
    succeeded: false,
    text: '主人检查后确认这次没有完成。',
  })
  reply(view())
  await click('已经完成')
  await absent('button', '已经完成')
  expect(sent()).toMatchObject({ succeeded: true, text: '主人检查后确认已经完成。' })
})

it('sets contact rights independently from the signer for shared local actions', async () => {
  const ann = { id: 'a'.repeat(64), name: 'Ann', channel: 'chat', kind: 'agent' }
  await open(view([ann]))
  await click('权限 · Ann')
  reply(view([{ ...ann, access: 'delegate' }]))
  await click('仅委托')
  expect(sent()).toMatchObject({ op: 'rights', id: ann.id, access: 'delegate' })
  reply(view([ann], { bodyOwners: { local: ann.id } }))
  await click('由 Ann 审批本机操作')
  expect(sent()).toMatchObject({ op: 'signer', body: 'local', id: ann.id })
  reply(view([ann]))
  await click('恢复主人审批')
  expect(sent()).toMatchObject({ op: 'signer', body: 'local', id: direct.identity.pubkey })
})

it('distinguishes relay readiness and delivery from registration and rotates only on confirmation', async () => {
  await open(view([], { relayReady: false }))
  await see('已启动，正在连接中继')
  reply(
    view([{ id: 'a'.repeat(64), name: 'A', kind: 'human', channel: 'chat', lastDelivery: 100 }], {
      relayReady: true,
    }),
  )
  await click('刷新状态')
  await see(/最近完成投递/)
  reply(view([], { online: false, off: true }))
  await click('下线')
  await click('撤销加密身份')
  await see(/原邀请链接/)
  reply({ enabled: false })
  await click('确认撤销')
  expect(sent()).toEqual({ agent: river.id, op: 'revoke', self })
  await absent('button', '确认撤销')
})

it('transitions from connecting to online automatically once the encrypted inbox is ready', async () => {
  await open(view([], { relayReady: false }))
  await see('已启动，正在连接中继')
  reply(view([], { relayReady: true }))
  await see('在线')
  expect(sent()).toEqual({ agent: river.id, op: 'read' })
})
