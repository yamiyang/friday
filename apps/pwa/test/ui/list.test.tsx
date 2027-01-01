import { Column, component, signal, type Handle } from '@kinyo/ui'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { Disclosure, Txt } from '../../src/components/ui'
import { MessageList, type Item } from '../../src/conversation/MessageList'
import { mountCanvases, selecting } from '../../src/host'
import {
  canvasOf,
  click,
  close,
  gone,
  install,
  mount,
  press,
  see,
  shown,
  tap,
  wheel,
} from './canvas'

afterEach(() => {
  close()
  vi.restoreAllMocks()
})

const TOTAL = 400
const live = new Set<string>()
const Row = component<{ name: string; height: number }>(({ onMount }) => {
  let id = ''
  onMount(() => {
    live.add(id)
    return () => live.delete(id)
  })
  return ({ name, height }) => {
    id = name
    return (
      <Column height={height}>
        <Txt selectable>{name}</Txt>
      </Column>
    )
  }
})
const row = (i: number, height = 60): Item => ({
  key: 'r' + i,
  // Wrong on purpose. The real height is known only after a layout.
  estimate: () => 25,
  render: () => <Row name={'row ' + i} height={height} />,
})
const range = (from: number, to: number, height?: number) =>
  Array.from({ length: to - from }, (_, i) => row(from + i, height))
function list(first: Item[]) {
  live.clear()
  const items = signal(first)
  const Host = component(({ ref }) => {
    const target = ref<Handle>()
    return () => <MessageList items={items.value} list={target} />
  })
  mount(<Host />)
  return items
}
const top = (name: string) =>
  page.getByText(name, { exact: true }).element().getBoundingClientRect().top

it('mounts only the rows near the viewport, wherever it is', async () => {
  list(range(0, TOTAL))
  await see('row 399')
  expect(live.size).toBeLessThan(80)
  expect(live).not.toContain('row 0')
  wheel(-100_000)
  await see('row 0')
  await expect.poll(() => live.has('row 399')).toBe(false)
  expect(live.size).toBeLessThan(120)
  wheel(100_000)
  await see('row 399')
  await expect.poll(() => live.has('row 0')).toBe(false)
})

it('fills the space when a visible row collapses', async () => {
  const fold: Item = {
    key: 'fold',
    estimate: () => 0,
    render: (memory) => (
      <Disclosure title="long" open memory={memory}>
        <Column height={9000} />
      </Disclosure>
    ),
  }
  list([fold, ...range(0, 200)])
  await see('row 199')
  wheel(-100_000)
  await shown('button', '收起long')
  await gone('row 0')
  await click('收起long')
  await see('row 0')
  await see('row 10')
  // The choice survives while the row itself is unmounted.
  wheel(100_000)
  await see('row 199')
  wheel(-100_000)
  await shown('button', '展开long')
})

it('holds the text being read while rows above it get their real heights', async () => {
  const items = list(range(100, 200))
  await see('row 199')
  wheel(-100_000)
  await see('row 100')
  const before = top('row 103')
  items.value = [...range(60, 100, 333), ...items.value.slice(1)]
  await see('row 99')
  await expect.poll(() => live.has('row 97')).toBe(true)
  expect(Math.abs(top('row 103') - before)).toBeLessThanOrEqual(1)
})

it('selects the whole conversation and keeps a selection while scrolling', async () => {
  list(range(0, TOTAL))
  await see('row 399')
  await tap('stage', 900, 1390)
  await press('{Control>}b{/Control}')
  expect(live.size).toBeLessThan(80)
  await press('{Control>}a{/Control}')
  expect(selecting()).toBe(true)
  const data = new DataTransfer()
  canvasOf('stage').dispatchEvent(new ClipboardEvent('copy', { clipboardData: data }))
  const text = data.getData('text/plain').split('\n')
  expect(text).toHaveLength(TOTAL)
  expect(text[0]).toBe('row 0')
  wheel(-100_000)
  await see('row 0')
  expect(live.size).toBe(TOTAL)
  await press('{Escape}')
  expect(selecting()).toBe(false)
  wheel(100_000)
  await expect.poll(() => live.size).toBeLessThan(120)
})

it('keeps selected text while its row is far away', async () => {
  list(range(0, TOTAL))
  await see('row 399')
  const box = page.getByText('row 395', { exact: true }).element().getBoundingClientRect()
  const mouse = (type: string, clientX: number) =>
    canvasOf('stage').dispatchEvent(
      new MouseEvent(type, { clientX, clientY: box.y + 8, bubbles: true, cancelable: true }),
    )
  mouse('mousedown', box.x + 1)
  mouse('mousemove', box.x + 200)
  mouse('mouseup', box.x + 200)
  expect(selecting()).toBe(true)
  wheel(-100_000)
  await see('row 0')
  expect(live).toContain('row 395')
  expect(selecting()).toBe(true)
})

it('ignores a scroll that ends with the page', async () => {
  list(range(0, TOTAL))
  await see('row 399')
  wheel(-500)
  close()
  await Promise.resolve()
  expect(live.size).toBe(0)
})

it('draws without a companion DOM unless a test asks for it', async () => {
  Reflect.deleteProperty(window, 'fridaySemantics')
  try {
    install()
    const unmount = mountCanvases(<Txt>plain</Txt>, undefined)
    expect(document.querySelectorAll('#stage *')).toHaveLength(1)
    expect(document.body.textContent).not.toContain('plain')
    unmount()
  } finally {
    Object.assign(window, { fridaySemantics: true })
  }
})
