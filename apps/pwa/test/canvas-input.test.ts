// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { interact } from '../src/canvas/input'
import { Tree, insert, remove, type Instance, type Props } from '../src/canvas/tree'
import { layout } from '../src/canvas/layout'
import { palette } from '../src/canvas/theme'
import { paint, type Hit } from '../src/canvas/paint'
import { config } from '../src/canvas/reconciler'

const cleanup: (() => void)[] = []
afterEach(() => {
  cleanup.splice(0).forEach((f) => f())
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function fixture() {
  const tree = new Tree()
  const canvas = document.createElement('canvas')
  canvas.tabIndex = 0
  document.body.append(canvas)
  const ctx = new Proxy(
    {
      measureText: (s: string) => ({
        width: s.length * 10,
        fontBoundingBoxAscent: 12,
        fontBoundingBoxDescent: 3,
      }),
      globalAlpha: 1,
    },
    { get: (t, k) => Reflect.get(t, k) ?? (() => {}) },
  ) as unknown as CanvasRenderingContext2D
  let hits: Hit[] = []
  const redraw = vi.fn()
  const controller = interact(canvas, tree, ctx, () => hits, redraw)
  cleanup.push(controller.destroy)
  function draw() {
    const colors = palette(false)
    hits = paint(
      ctx,
      layout(tree, ctx, 360, 420, colors, false),
      360,
      420,
      colors,
      controller.state,
      redraw,
      0,
    ).hits
    controller.sync()
  }
  function add(type: string, props: Props = {}, parent: Instance | Tree = tree) {
    const item = tree.instance(type, props)
    insert(parent, item)
    return item
  }
  function point(event: string, x: number, y: number, touch = false, button = 0) {
    canvas.dispatchEvent(
      new PointerEvent('pointer' + event, {
        clientX: x,
        clientY: y,
        pointerType: touch ? 'touch' : 'mouse',
        button,
        cancelable: true,
      }),
    )
  }
  function click(x: number, y: number, touch = false) {
    point('down', x, y, touch)
    point('up', x, y, touch)
  }
  function key(key: string, flags: KeyboardEventInit = {}) {
    const e = new KeyboardEvent('keydown', { key, cancelable: true, ...flags })
    window.dispatchEvent(e)
    return e.defaultPrevented
  }
  function wheel(x: number, y: number, dy: number, mode = 0) {
    const e = new WheelEvent('wheel', {
      clientX: x,
      clientY: y,
      deltaY: dy,
      deltaMode: mode,
      cancelable: true,
    })
    canvas.dispatchEvent(e)
    return e.defaultPrevented
  }
  return {
    add,
    key,
    wheel,
    tree,
    canvas,
    controller,
    redraw,
    draw,
    point,
    click,
    locate: (n: Instance) => hits.find((h) => h.node === n)!,
  }
}

it('routes composition, native edits, password clearing, caret, selection and blur through one input bridge', () => {
  vi.useFakeTimers()
  const { tree, add, draw, point, click, key, controller, redraw, canvas } = fixture()
  const area = add('div')
  const onChange = vi.fn(),
    onKeyDown = vi.fn((e) => {
      if (e.key === 'Enter') e.preventDefault()
    })
  const field = add('textarea', { placeholder: 'type', onChange, onKeyDown }, area)
  const url = add('input', { type: 'url', 'aria-label': 'url', maxLength: 50 }, area)
  draw()
  vi.advanceTimersByTime(600)
  point('move', 20, 18)
  expect(canvas.style.cursor).toBe('text')
  click(20, 18)
  draw()
  const editor = document.querySelector('textarea')!
  expect(document.activeElement).toBe(editor)
  editor.dispatchEvent(new CompositionEvent('compositionstart'))
  vi.advanceTimersByTime(600)
  key('Enter')
  expect(onKeyDown).not.toHaveBeenCalled()
  editor.value = '中文abcdefg'
  editor.dispatchEvent(new Event('input'))
  controller.sync()
  editor.dispatchEvent(new CompositionEvent('compositionend'))
  expect(onChange).toHaveBeenCalledOnce()
  expect(key('Enter')).toBe(true)
  expect(key('Enter', { isComposing: true })).toBe(false)
  draw()
  field.select()
  expect(editor.selectionEnd).toBe(9)
  point('down', 13, 16)
  point('move', 37, 16)
  point('up', 37, 16)
  expect(editor.selectionEnd).toBe(3)
  click(180, 31, true)
  editor.dispatchEvent(new Event('keyup'))
  vi.advanceTimersByTime(600)
  expect(controller.state.blink).toBe(false)
  draw()
  key('Tab')
  expect(tree.active).toBe(url)
  editor.value = 'one\ntwo'
  editor.dispatchEvent(new Event('input'))
  expect(url.value).toBe('onetwo')
  url.props.value = 'external'
  draw()
  expect(editor.value).toBe('external')
  url.props.readOnly = true
  click(15, 75, true)
  url.hidden = true
  draw()
  url.hidden = false
  remove(area, url)
  draw()
  expect(editor.isConnected).toBe(false)
  editor.dispatchEvent(new Event('compositionstart'))
  editor.dispatchEvent(new Event('compositionend'))
  editor.dispatchEvent(new Event('input'))
  expect(redraw).toHaveBeenCalled()
})

it('supports keyboard traversal, submit validation, refusal of disabled actions, and safe link opens', () => {
  const { tree, add, draw, key, click, point, canvas } = fixture()
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const submit = vi.fn((e) => e.preventDefault())
  const form = add('form', { onSubmit: submit })
  const blocked = add('button', { disabled: true, type: 'button' }, form)
  const field = add('input', { required: true }, form)
  const label = add('label', {}, form)
  const check = add('input', { type: 'checkbox', required: true }, label)
  add('raw', { text: 'required' }, label)
  const button = add('button', { className: 'btn', title: 'Save' }, form)
  add('raw', { text: 'save' }, button)
  const link = add('a', { href: 'https://example.com' }, form)
  add('raw', { text: 'link' }, link)
  const details = add('details', {}, form),
    summary = add('summary', {}, details)
  add('raw', { text: 'expand' }, summary)
  const box = add('input', { tabIndex: -1 }, form)
  draw()
  key('Tab', { shiftKey: true })
  expect(tree.active).toBe(summary)
  key('Enter')
  expect(details.open).toBe(true)
  key('Tab')
  expect(tree.active).toBe(field)
  key('Tab', { shiftKey: true })
  expect(tree.active).toBe(summary)
  blocked.focus()
  blocked.click()
  expect(tree.active).toBe(summary)
  button.click()
  expect(tree.active).toBe(field)
  field.input = 'ok'
  key('Enter')
  expect(tree.active).toBe(check)
  key(' ')
  expect(check.checked).toBe(true)
  button.props.disabled = true
  field.focus()
  key('Enter')
  expect(submit).not.toHaveBeenCalled()
  button.props.disabled = false
  key('Enter')
  expect(submit).toHaveBeenCalledOnce()
  link.click()
  expect(open).toHaveBeenCalledOnce()
  link.props.href = 'javascript:void(0)'
  link.click()
  expect(open).toHaveBeenCalledOnce()
  box.focus()
  key('x')
  const overlay = add('div', { className: 'overlay', onMouseDown: vi.fn() }, form)
  const dialog = add('div', { className: 'dialog' }, overlay)
  const close = add('button', { className: 'btn', title: 'close' }, dialog)
  add('raw', { text: 'close' }, close)
  draw()
  key('x')
  key('Tab')
  expect(tree.active).toBe(close)
  point('move', 175, 209)
  expect(canvas.title).toBe('close')
  key('Enter')
  click(16.5, 210, true)
  expect(overlay.props.onMouseDown).not.toHaveBeenCalled()
  click(2, 2)
  expect(overlay.props.onMouseDown).toHaveBeenCalledOnce()
  point('move', 1, 1)
  point('leave', 0, 0)
  expect(tree.hover).toBeUndefined()
})
it('scrolls, cancels drags, and copies a selected segment without activating nearby controls', () => {
  const { tree, add, draw, key, click, point, wheel, locate, canvas } = fixture()
  const list = add('div', { className: 'messages' })
  const p = add('p', {}, list)
  add('raw', { text: 'abcdefghijklmnopqrst' }, p)
  const label = add('label', { className: 'consent' }, list)
  const check = add('input', { type: 'checkbox' }, label)
  add('raw', { text: 'agree' }, label)
  const disabled = add('button', { className: 'btn', disabled: true }, list)
  const trigger = add('button', { className: 'btn', onClick: vi.fn() }, list)
  for (let i = 0; i < 38; i++) {
    const item = add('p', {}, list)
    add('raw', { text: String(i) }, item)
  }
  draw()
  expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
  click(20, 20, true)
  point('move', 14, 20)
  point('move', 14, 20)
  expect(canvas.style.cursor).toBe('text')
  point('move', 14, locate(disabled).y + 2)
  expect(canvas.style.cursor).toBe('not-allowed')
  point('move', 355, 10)
  expect(canvas.style.cursor).toBe('default')
  click(40, locate(label).y + 5)
  expect(check.checked).toBe(true)
  point('down', 14, 20, false, 2)
  point('up', 14, 20)
  point('down', 14, 20)
  point('move', 15, 20)
  point('move', 65, 20)
  point('up', 65, 20)
  const setData = vi.fn()
  const copy = () =>
    document.dispatchEvent(
      Object.assign(new Event('copy', { cancelable: true }), { clipboardData: { setData } }),
    )
  canvas.focus()
  copy()
  expect(setData).toHaveBeenCalledWith('text/plain', 'abcde')
  draw()
  point('down', 24, 20)
  point('move', 70, 120)
  point('cancel', 0, 0)
  point('down', 20, locate(trigger).y + 2)
  point('up', 24, 20)
  expect(trigger.props.onClick).not.toHaveBeenCalled()
  point('down', 350, 15)
  point('move', 345, 40)
  point('up', 345, 40)
  point('down', 120, 160, true)
  point('move', 120, 60, true)
  point('up', 120, 60, true)
  expect(list.scrollTop).toBe(100)
  expect(wheel(30, 22, 2, 1)).toBe(true)
  expect(list.scrollTop).toBe(132)
  expect(wheel(2, 1, -1000)).toBe(true)
  expect(list.scrollTop).toBe(0)
  expect(wheel(-1, -1, 10)).toBe(false)
  key('Tab')
  key('End')
  trigger.focus()
  key('End')
  expect(list.scrollTop).toBe(list.scrollHeight - list.h)
  key('Home')
  expect(list.scrollTop).toBe(0)
  key('x')
  tree.focus()
  copy()
  key('PageDown')
  expect(list.scrollTop).toBe(list.h)
})

it('supports the reconciler host lifecycle for hidden, preloaded and post-paint content', () => {
  vi.useFakeTimers()
  const item = new Tree().instance('input', {})
  config.hideInstance!(item)
  expect(item.hidden).toBe(true)
  config.unhideInstance!(item, {})
  expect(item.hidden).toBe(false)
  expect(config.preloadInstance(item, 'input', {})).toBe(true)
  const done = vi.fn()
  config.requestPostPaintCallback(done)
  vi.advanceTimersByTime(1)
  expect(done).toHaveBeenCalledOnce()
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  config.bindToConsole('log', ['a'], 'scene')()
  config.bindToConsole('other', ['b'], 'scene')()
  expect(log).toHaveBeenCalledTimes(2)
})

it('keeps hard breaks and skips wrap boundaries when copying multiline text', () => {
  const { add, draw, canvas, controller } = fixture()
  const node = add('p')
  const text = 'ab\n\nc' + 'd'.repeat(45)
  add('raw', { text }, node)
  draw()
  canvas.focus()
  controller.state.selection = { node, start: 1, end: text.length }
  const setData = vi.fn()
  document.dispatchEvent(Object.assign(new Event('copy'), { clipboardData: { setData } }))
  expect(setData).toHaveBeenCalledWith('text/plain', text.slice(1))
})

it('scrolls a multiline draft independently and keeps the composer height fixed', () => {
  const { add, draw, point, wheel, canvas } = fixture()
  const wrap = add('div', { className: 'composer' })
  const field = add('textarea', { defaultValue: 'word\n'.repeat(20) }, wrap)
  draw()
  field.focus()
  draw()
  expect(field.scrollTop).toBeGreaterThan(0)
  expect(wheel(30, 30, -1000)).toBe(true)
  draw()
  expect(field.scrollTop).toBe(0)
  point('move', field.w - 4, field.h - 4)
  expect(canvas.style.cursor).toBe('text')
})
it('resizes profile fields by dragging their bottom right grip', () => {
  const { add, draw, point, canvas } = fixture()
  const field = add('textarea', {}, add('div', { className: 'field' }))
  draw()
  const h = field.h
  point('move', field.w - 4, h - 4)
  expect(canvas.style.cursor).toBe('ns-resize')
  point('down', field.w - 4, h - 4)
  point('move', field.w - 4, h + 46)
  point('up', field.w - 4, h + 46)
  draw()
  expect(field.h).toBeCloseTo(h + 50)
})
