import { TreeDiagram } from '../../src/organization/TreeDiagram'
import { page } from 'vitest/browser'
import {
  app,
  fakeDirect,
  leave,
  leavePersonalMode,
  personalMode,
  publish,
  stubFetch,
} from './fixture'
import { afterEach, expect, test, vi } from 'vitest'
import { treeLayout } from '../../src/organization/tree'
import { drag } from '../../src/organization/drag'
import { OrganizationPanel } from '../../src/organization/OrganizationPanel'
import { canvasOf, click, close, mount, see } from './canvas'

const alice = { id: 'alice', name: 'Alice', kind: 'being' as const, address: null, parent: null }
const bob = { id: 'bob', name: 'Bob', kind: 'being' as const, address: null, parent: null }
const candidates = [
  { id: 'alice', name: 'Alice', kind: 'being' as const },
  { id: 'bob', name: 'Bob', kind: 'being' as const },
  { id: 'carol', name: 'Carol', kind: 'human' as const },
]
afterEach(() => {
  leave()
  leavePersonalMode()
  close()
  vi.unstubAllGlobals()
})

test('the manager is centered above its reports and each branch has a connector', () => {
  const layout = treeLayout(
    [
      alice,
      { ...bob, parent: 'alice' },
      { ...bob, id: 'carol', parent: 'alice' },
      { ...bob, id: 'dave', parent: 'bob' },
    ],
    500,
  )
  const nodes = Object.fromEntries(layout.nodes.map((node) => [node.member.id, node]))
  expect(nodes.alice!.x).toBe((nodes.bob!.x + nodes.carol!.x) / 2)
  expect(nodes.dave!.x).toBe(nodes.bob!.x)
  expect(nodes.bob!.y).toBe(nodes.carol!.y)
  expect(nodes.dave!.y).toBeGreaterThan(nodes.bob!.y)
  expect(layout.edges.map(({ from, to }) => [from.member.id, to.member.id])).toEqual([
    ['alice', 'bob'],
    ['bob', 'dave'],
    ['alice', 'carol'],
  ])
  expect(treeLayout([alice, bob], 200).width).toBeGreaterThan(200)
  expect(treeLayout([], 200)).toMatchObject({ nodes: [], edges: [], width: 200 })
})

test('dragging uses the destination card or the root target and ignores empty space', () => {
  const move = vi.fn()
  const select = vi.fn()
  const tree = drag(move, select)
  tree.down('alice')
  tree.up('bob')
  tree.down('bob')
  tree.up(null)
  tree.down('bob')
  tree.up('bob')
  tree.down('alice')
  tree.cancel()
  tree.up('bob')
  tree.down('alice')
  tree.up(undefined)
  tree.down(null)
  tree.up('bob')
  expect(select).toHaveBeenCalledExactlyOnceWith('bob')
  expect(move.mock.calls).toEqual([
    ['alice', 'bob'],
    ['bob', null],
  ])
})

test('organization panel lists members and can add a known person', async () => {
  const data = [alice, bob]
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    if (body.op === 'add')
      data.push({ ...candidates[2]!, kind: 'being', address: null, parent: null })
    return Response.json({ members: data })
  })
  vi.stubGlobal('fetch', request)
  mount(<OrganizationPanel candidates={candidates} />, null)
  await see('Alice · Being')
  await see('Bob · Being')
  await click('添加 Carol')
  expect(request).toHaveBeenLastCalledWith(
    '/local/v1/organization',
    expect.objectContaining({
      body: JSON.stringify({ op: 'add', ...candidates[2] }),
    }),
  )
  await see('Carol · Being')
})

test('the organization panel displays a failed request and can reload', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ members: [] }))
  vi.stubGlobal('fetch', request)
  mount(<OrganizationPanel candidates={[]} />, null)
  await see('组织架构操作失败，请重试。')
  await click('刷新组织架构')
  await see('组织中还没有成员。')
})

test('an actual organization dialog supports dragging and selecting nodes', async () => {
  personalMode()
  const direct = fakeDirect()
  const request = vi.fn<typeof fetch>(async (url, init) => {
    if (url === '/local/v1/state')
      return Response.json({
        agents: [{ id: 'default', name: 'Alice', gender: '', persona: '' }],
        model: { baseURL: 'https://fixture.invalid/v1', model: 'mock' },
      })
    const body = JSON.parse(String(init?.body))
    return Response.json({
      members: [
        alice,
        { ...bob, parent: body.op === 'move' ? 'alice' : null },
        { id: 'carol', name: 'Carol', kind: 'human', address: null, parent: 'alice' },
      ],
    })
  })
  stubFetch(request)
  app(direct)
  await expect.poll(() => direct.start.mock.calls.length).toBeGreaterThan(0)
  publish(direct, [
    {
      pubkey: 'a'.repeat(64),
      name: 'Valerie',
      request: false,
      messages: [],
      unreadCount: 0,
    } as never,
  ])
  await click('组织架构')
  await see('添加 Valerie')
  await see('Alice · Being')
  await see('Bob · Being')
  await see('Carol · 人员')
  function pointer(event: string, text: string) {
    const bounds = page.getByText(text, { exact: true }).element().getBoundingClientRect()
    const canvas = canvasOf('layer')
    canvas.dispatchEvent(
      new PointerEvent(event, {
        clientX: bounds.left + 3,
        clientY: bounds.top + bounds.height / 2,
        bubbles: true,
        button: 0,
        pointerId: 1,
      }),
    )
  }
  pointer('pointerdown', 'Bob · Being')
  pointer('pointerup', 'Alice · Being')
  expect(request).toHaveBeenLastCalledWith(
    '/local/v1/organization',
    expect.objectContaining({
      body: JSON.stringify({ op: 'move', id: 'bob', parent: 'alice' }),
    }),
  )
  pointer('pointerdown', 'Bob · Being')
  pointer('pointerup', 'Bob · Being')
  await see('直属上级 Alice')
  await see('平级 Carol')
  await see('直属下属 无')
  pointer('pointerdown', 'Alice · Being')
  pointer('pointerup', 'Alice · Being')
  await see('直属上级 无')
  await see('平级 无')
  await see('直属下属 Bob、Carol')
})

test('wide charts can pan and a drag highlights the destination before snapping', async () => {
  const members = Array.from({ length: 5 }, (_, i) => ({
    id: String(i),
    label: 'Member ' + i,
    parent: null,
  }))
  const onMove = vi.fn()
  mount(<TreeDiagram members={members} width={350} onMove={onMove} onSelect={vi.fn()} />, null)
  await see('Member 0')
  await click('向右查看')
  await click('向右查看')
  await click('向右查看')
  await see('Member 4')
  await click('向左查看')
  await click('向左查看')
  await click('向左查看')
  await see('Member 1')
  function pointer(type: string, text: string) {
    const rect = page.getByText(text, { exact: true }).element().getBoundingClientRect()
    canvasOf('stage').dispatchEvent(
      new PointerEvent(type, {
        clientX: rect.left + 2,
        clientY: rect.top + rect.height / 2,
        pointerId: 1,
        bubbles: true,
      }),
    )
  }
  pointer('pointerdown', 'Member 0')
  pointer('pointermove', 'Member 1')
  pointer('pointerup', 'Member 1')
  expect(onMove).toHaveBeenCalledExactlyOnceWith('0', '1')
})
