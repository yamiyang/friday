import { TreeDiagram } from '../../src/organization/TreeDiagram'
import { page } from 'vitest/browser'
import {
  app,
  deferred,
  fakeDirect,
  leave,
  leavePersonalMode,
  personalMode,
  stubFetch,
} from './fixture'
import { afterEach, expect, test, vi } from 'vitest'
import { treeLayout } from '../../src/organization/tree'
import { drag } from '../../src/organization/drag'
import { OrganizationPanel } from '../../src/organization/OrganizationPanel'
import { absent, canvasOf, click, close, gone, mount, see } from './canvas'

const alice = { id: 'alice', name: 'Alice', kind: 'being' as const, address: null, parent: null }
const bob = { id: 'bob', name: 'Bob', kind: 'being' as const, address: null, parent: null }
const owner = { key: 'a'.repeat(64), name: 'Owner' }
const beings = [alice, bob]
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

test('the owner and all local Beings are immediately visible while organization data loads', async () => {
  const loading = deferred<Response>()
  const request = vi.fn<typeof fetch>(() => loading.promise)
  vi.stubGlobal('fetch', request)
  mount(<OrganizationPanel owner={owner} beings={beings} />, null)
  await see('Owner · 我')
  await see('Alice · Being')
  await see('Bob · Being')
  await gone('组织中还没有成员。')
  await absent('button', /^添加 /)
  expect(request).toHaveBeenCalledWith(
    '/local/v1/organization',
    expect.objectContaining({
      body: JSON.stringify({ op: 'list', owner }),
    }),
  )
  loading.resolve(Response.json({ members: [] }))
  await see('Alice · Being')
})

test('the organization panel displays a failed request and can reload', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ members: [] }))
  vi.stubGlobal('fetch', request)
  mount(<OrganizationPanel owner={owner} beings={[]} />, null)
  await see('组织架构操作失败，请重试。')
  await click('刷新组织架构')
  await see('Owner · 我')
})

test('an actual organization dialog supports dragging and selecting nodes', async () => {
  personalMode()
  const direct = fakeDirect()
  const request = vi.fn<typeof fetch>(async (url, init) => {
    if (url === '/local/v1/state')
      return Response.json({
        agents: [{ id: 'default', name: 'Alice', gender: '', persona: '', model: 'mock' }],
      })
    const body = JSON.parse(String(init?.body))
    return Response.json({
      members: [
        { ...alice, id: 'default' },
        { ...bob, parent: body.op === 'move' ? 'default' : null },
        { id: 'carol', name: 'Carol', kind: 'human', address: null, parent: 'default' },
      ],
    })
  })
  stubFetch(request)
  app(direct)
  await expect.poll(() => direct.start.mock.calls.length).toBeGreaterThan(0)
  await click('组织架构')
  await absent('button', /^添加 /)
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
      body: JSON.stringify({ op: 'move', id: 'bob', parent: 'default' }),
    }),
  )
  pointer('pointerdown', 'Bob · Being')
  pointer('pointerup', 'Bob · Being')
  await see('直属上级 Alice')
  await see('平级 Carol')
  await see('直属下属 无')
  pointer('pointerdown', 'Alice · Being')
  pointer('pointerup', 'Alice · Being')
  await see('直属上级 Bob')
  await see('平级 无')
  await see('直属下属 Bob、Carol')
  pointer('pointerdown', 'Bob · 我')
  pointer('pointerup', 'Bob · 我')
  await see('直属上级 无')
})

test('wide charts pan without bounds and a drag highlights the destination before snapping', async () => {
  const members = Array.from({ length: 5 }, (_, i) => ({
    id: String(i),
    label: 'Member ' + i,
    parent: null,
  }))
  const onMove = vi.fn()
  mount(<TreeDiagram members={members} width={350} onMove={onMove} onSelect={vi.fn()} />, null)
  await see('Member 0')
  await see('Member 4')
  await absent('button', '向左查看')
  await absent('button', '向右查看')
  await click('原始大小')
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
  const canvas = canvasOf('stage')
  const card = () => page.getByText('Member 0', { exact: true }).element().getBoundingClientRect()
  const origin = card()
  const blankX = origin.left - 4
  const blankY = origin.top - 20
  const blank = (type: string, x: number, y: number) =>
    canvas.dispatchEvent(
      new PointerEvent(type, {
        clientX: x,
        clientY: y,
        pointerId: 1,
        bubbles: true,
      }),
    )
  const source = () =>
    page.getByText('Member 0', { exact: true }).element().getBoundingClientRect().left
  const start = source()
  blank('pointerdown', blankX, blankY)
  blank('pointermove', blankX, blankY + 40)
  blank('pointerup', blankX, blankY + 40)
  await expect.poll(() => card().top).toBeCloseTo(origin.top + 40, 0)
  blank('pointerdown', blankX, blankY + 40)
  blank('pointermove', blankX, blankY)
  blank('pointerup', blankX, blankY)
  await expect.poll(() => card().top).toBeCloseTo(origin.top, 0)
  blank('pointerdown', blankX, blankY)
  blank('pointermove', blankX - 600, blankY)
  blank('pointerup', blankX - 600, blankY)
  await see('Member 4')
  const moved = page.getByText('Member 4', { exact: true }).element().getBoundingClientRect().left
  expect(moved).toBeLessThan(origin.left + 120)
  expect(onMove).not.toHaveBeenCalled()
  blank('pointerdown', blankX, blankY)
  blank('pointermove', blankX + 600, blankY)
  blank('pointerup', blankX + 600, blankY)
  await expect.poll(source).toBeCloseTo(start, 0)
  pointer('pointermove', 'Member 0')
  pointer('pointerdown', 'Member 0')
  pointer('pointermove', 'Member 1')
  pointer('pointerup', 'Member 1')
  expect(onMove).toHaveBeenCalledExactlyOnceWith('0', '1')
  await click('适配全图')
  await see('Member 0')
  await see('Member 4')
  const fitStart = source()
  const target = page.getByText('Member 4', { exact: true }).element().getBoundingClientRect().left
  pointer('pointerdown', 'Member 0')
  pointer('pointermove', 'Member 4')
  await expect.poll(source).toBeCloseTo(target, 0)
  expect(onMove).toHaveBeenCalledTimes(1)
  pointer('pointercancel', 'Member 4')
  await expect.poll(source).toBeCloseTo(fitStart, 0)
  pointer('pointerdown', 'Member 0')
  pointer('pointermove', 'Member 4')
  pointer('pointerup', 'Member 4')
  expect(onMove).toHaveBeenLastCalledWith('0', '4')
  const y = page.getByText('Member 0', { exact: true }).element().getBoundingClientRect().top + 8
  const outside = (event: string, clientX: number) =>
    canvas.dispatchEvent(
      new PointerEvent(event, {
        clientX,
        clientY: y,
        pointerId: 1,
        bubbles: true,
      }),
    )
  outside('pointerdown', -3)
  outside('pointermove', -2)
  outside('pointerup', -1)
  pointer('pointerdown', 'Member 0')
  outside('pointerup', 377)
  expect(onMove).toHaveBeenCalledTimes(2)
})
