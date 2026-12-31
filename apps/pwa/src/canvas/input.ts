import type { Hit, Input } from './paint'
import type { Instance, Tree } from './tree'

function nearest(n: Instance | undefined, match: (item: Instance) => boolean) {
  while (n && !match(n)) n = n.parent
  return n
}
function emit(target: Instance, type: string, nativeEvent?: Event) {
  const event = Object.assign(
    {
      target,
      currentTarget: target,
      nativeEvent,
      preventDefault: () => nativeEvent?.preventDefault(),
    },
    nativeEvent instanceof KeyboardEvent
      ? { key: nativeEvent.key, shiftKey: nativeEvent.shiftKey }
      : {},
  )
  target.props[type]?.(event)
}
export function interact(
  canvas: HTMLCanvasElement,
  tree: Tree,
  ctx: CanvasRenderingContext2D,
  read: () => Hit[],
  redraw: () => void,
) {
  const controller = new AbortController()
  const signal = controller.signal
  const editor = document.createElement('textarea')
  editor.tabIndex = -1
  editor.autocomplete = 'off'
  editor.spellcheck = false
  editor.setAttribute('aria-label', '文字输入')
  const state: Input = { from: 0, to: 0, blink: true, keyboard: false }
  let composing = false
  let drag:
    | {
        x: number
        y: number
        top: number
        start: number
        node?: Instance
        hit?: Hit
        scroll?: Instance
        resize?: number
        moved: boolean
        touch: boolean
      }
    | undefined
  const at = (x: number, y: number) =>
    read().findLast((v) => x >= v.x && x < v.x + v.w && y >= v.y && y < v.y + v.h)
  const locate = (node: Instance) => read().find((v) => v.node === node)
  const update = () => {
    if (tree.active) tree.active.manualScroll = false
    state.from = editor.selectionStart
    state.to = editor.selectionEnd
    state.blink = true
    redraw()
  }
  function reveal(n: Instance) {
    const area = nearest(n.parent, (i) => i.style.scroll)
    if (!area) return
    let y = n.y
    for (let a = n.parent; a && a !== area; a = a.parent) y += a.y
    area.scrollTop = Math.max(0, Math.min(y, Math.max(area.scrollTop, y + n.h - area.h)))
  }
  tree.select = () => {
    editor.select()
    update()
  }
  tree.focus = (n) => {
    if (n?.disabled) return
    if (tree.active !== n) {
      const prev = tree.active
      tree.active = n
      state.selection = undefined
      if (prev) emit(prev, 'onBlur')
      if (n) reveal(n)
      if (n?.control && !n.check) {
        editor.readOnly = !!n.props.readOnly
        editor.inputMode = n.props.type === 'url' ? 'url' : 'text'
        editor.maxLength = n.props.maxLength ?? 524288
        editor.value = n.value
        editor.setAttribute(
          'aria-label',
          n.props['aria-label'] || n.props.placeholder || '文字输入',
        )
        canvas.after(editor)
        editor.focus({ preventScroll: true })
        update()
      } else {
        editor.blur()
        editor.remove()
        editor.value = ''
        canvas.focus({ preventScroll: true })
      }
      if (n) emit(n, 'onFocus')
    }
    redraw()
  }
  function submit(n: Instance) {
    const form = n.closest('form')
    if (!form) return
    for (const k of form.walk()) {
      if (k.disabled) continue
      if (k.props.required && !form.props.noValidate && !(k.check ? k.checked : k.value)) {
        tree.focus(k)
        return
      }
    }
    const button = Array.from(form.walk()).find(
      (k) => k.type === 'button' && k.props.type !== 'button',
    )
    if (button?.disabled) return
    emit(form, 'onSubmit')
  }
  tree.activate = (n) => {
    if (n.disabled) return
    if (n.check) {
      n.checked = !n.checked
      emit(n, 'onChange')
    }
    if (n.type === 'summary') {
      const details = n.parent!
      details.open = !details.open
    }
    if (n.type === 'a' && n.props.href && /^(https?:|mailto:|\/|#)/i.test(n.props.href))
      window.open(n.props.href, '_blank', 'noopener,noreferrer')
    if (n.has('overlay')) emit(n, 'onMouseDown')
    emit(n, 'onClick')
    if (n.type === 'button' && n.props.type !== 'button') submit(n)
    redraw()
  }
  const control = (hit?: Hit) => {
    const item = nearest(hit?.node, (i) => i.interactive || i.has('overlay') || i.type === 'label')
    if (item?.type === 'label') return Array.from(item.walk()).find((i) => i.control)
    if (item?.has('overlay') && hit?.node !== item) return
    return item
  }
  const offset = (hit: Hit, node: Instance, x: number, y: number) => {
    if (!node.runs.length || (node.control && !node.value)) return 0
    const index = Math.max(
      0,
      Math.floor((y - hit.top + node.scrollTop - node.style.top) / node.style.height),
    )
    const line = node.runs.filter(
      (r) => Math.abs(r.y - node.style.top - index * node.style.height) < 0.1,
    )
    const r = line.find((v) => v.x + v.w >= x - hit.left + node.scrollLeft) ?? line.at(-1)
    if (!r) return node.runs.at(-1)!.end
    ctx.font = r.owner.style.font
    let i = 0,
      last = 0
    for (const ch of r.text) {
      const next = ctx.measureText(r.text.slice(0, i + ch.length)).width
      if ((last + next) / 2 > x - hit.left + node.scrollLeft - r.x) break
      last = next
      i += ch.length
    }
    return r.start + i
  }
  function scroll(area: Instance, top: number) {
    area.manualScroll = true
    area.scrollTop = Math.max(0, Math.min(area.scrollHeight - area.h, top))
    emit(area, 'onScroll')
    redraw()
  }
  function grip(hit: Hit | undefined, x: number, y: number) {
    return hit?.node.style.grip && x - hit.left > hit.node.w - 14 && y - hit.top > hit.node.h - 14
  }
  function point(e: PointerEvent) {
    const r = canvas.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0) return
      const { x, y } = point(e)
      const hit = at(x, y)
      const action = control(hit)
      const touch = e.pointerType === 'touch'
      state.keyboard = false
      state.selection = undefined
      const area = nearest(hit?.node, (k) => k.style.scroll && k.scrollHeight > k.h)
      const node = nearest(hit?.node, (k) => k.runs.length > 0)
      const start = node && hit ? offset(hit, node, x, y) : 0
      drag = {
        hit,
        node,
        x,
        y,
        top: area?.scrollTop ?? 0,
        scroll: area,
        resize: grip(hit, x, y) ? hit!.node.h : undefined,
        start,
        moved: false,
        touch,
      }
      canvas.setPointerCapture?.(e.pointerId)
      e.preventDefault()
      if (!touch && !drag.resize) {
        tree.focus(action?.interactive ? action : undefined)
        if (node?.control && !node.props.readOnly) {
          editor.setSelectionRange(start, start)
          update()
        }
      }
    },
    { signal },
  )
  canvas.addEventListener(
    'pointermove',
    (e) => {
      const { x, y } = point(e)
      const hit = at(x, y),
        action = control(hit)
      if (drag) {
        const { node, start } = drag
        if (Math.hypot(x - drag.x, y - drag.y) > 4) drag.moved = true
        if (!drag.moved) return
        if (drag.resize) {
          drag.hit!.node.fieldHeight = Math.max(32, drag.resize + y - drag.y)
          redraw()
          return
        }
        if (drag.touch && drag.scroll) {
          scroll(drag.scroll, drag.top + drag.y - y)
          return
        }
        if (node && drag.hit) {
          const end = offset(drag.hit, node, x, y)
          if (node.control) {
            editor.setSelectionRange(Math.min(start, end), Math.max(start, end))
            update()
          } else {
            state.selection = { node, start: Math.min(start, end), end: Math.max(start, end) }
            redraw()
          }
        }
        return
      }
      canvas.style.cursor = grip(hit, x, y)
        ? 'ns-resize'
        : action?.disabled
          ? 'not-allowed'
          : action?.control && !action.check
            ? 'text'
            : action
              ? 'pointer'
              : hit?.run
                ? 'text'
                : 'default'
      canvas.title = nearest(hit?.node, (k) => !!k.props.title)?.props.title || ''
      if (tree.hover !== hit?.node) {
        tree.hover = hit?.node
        redraw()
      }
    },
    { signal },
  )
  canvas.addEventListener(
    'pointerup',
    (e) => {
      const prev = drag
      drag = undefined
      if (!prev || prev.moved) return
      const { x, y } = point(e)
      const action = control(at(x, y))
      if (action !== control(prev.hit)) return
      if (prev.touch) {
        tree.focus(action?.interactive ? action : undefined)
        if (action?.control && !action.props.readOnly) {
          editor.setSelectionRange(prev.start, prev.start)
          update()
        }
      }
      if (action) tree.activate(action)
    },
    { signal },
  )
  canvas.addEventListener(
    'pointercancel',
    () => {
      drag = undefined
    },
    { signal },
  )
  canvas.addEventListener(
    'pointerleave',
    () => {
      tree.hover = undefined
      redraw()
    },
    { signal },
  )
  canvas.addEventListener(
    'wheel',
    (e) => {
      const r = canvas.getBoundingClientRect()
      const item = nearest(
        at(e.clientX - r.left, e.clientY - r.top)?.node,
        (k) => k.style.scroll && k.scrollHeight > k.h,
      )
      if (item) {
        e.preventDefault()
        scroll(item, item.scrollTop + e.deltaY * (e.deltaMode === 1 ? 16 : 1))
      }
    },
    { signal, passive: false },
  )
  editor.addEventListener(
    'input',
    (e) => {
      const n = tree.active
      if (n) {
        n.input = n.type === 'input' ? editor.value.replace(/[\r\n]/g, '') : editor.value
        if (n.input !== editor.value) editor.value = n.input
        n.props.onChange?.({ target: editor, currentTarget: editor, nativeEvent: e })
        update()
      }
    },
    { signal },
  )
  editor.addEventListener(
    'compositionstart',
    (e) => {
      composing = true
      if (tree.active) emit(tree.active, 'onCompositionStart', e)
    },
    { signal },
  )
  editor.addEventListener(
    'compositionend',
    (e) => {
      composing = false
      if (tree.active) emit(tree.active, 'onCompositionEnd', e)
      update()
    },
    { signal },
  )
  editor.addEventListener('selectionchange', update, { signal })
  editor.addEventListener('keyup', update, { signal })
  document.addEventListener(
    'copy',
    (e) => {
      const sel = state.selection
      if (!sel || document.activeElement !== canvas) return
      const text = sel.node.runs
        .map((r, i, runs) => '\n'.repeat(r.start - (runs[i - 1]?.end ?? 0)) + r.text)
        .join('')
        .slice(sel.start, sel.end)
      e.clipboardData?.setData('text/plain', text)
      e.preventDefault()
    },
    { signal },
  )
  window.addEventListener(
    'keydown',
    (e) => {
      const n = tree.active
      if (e.isComposing || composing || e.keyCode === 229) return
      state.keyboard = true
      const modal = read().findLast((v) => v.node.has('overlay'))?.node
      const focusable = (i: Instance): boolean =>
        i.interactive && !i.disabled && i.props.tabIndex !== -1 && !i.style.hidden
      if (e.key === 'Tab') {
        e.preventDefault()
        const list: Array<Instance> = []
        function collect(k: Instance) {
          if (focusable(k)) list.push(k)
          k.content.forEach(collect)
        }
        if (modal) collect(modal)
        else tree.children.forEach(collect)
        const index = n ? list.indexOf(n) : -1
        tree.focus(
          list[(index + (e.shiftKey ? (index < 0 ? 0 : -1) : 1) + list.length) % list.length],
        )
        return
      }
      if (n && (!modal || modal.contains(n))) {
        for (let k: Instance | undefined = n; k; k = k.parent) emit(k, 'onKeyDown', e)
        if (e.defaultPrevented) return
        if (e.key === 'Enter' && n.type === 'input' && !n.check) {
          e.preventDefault()
          submit(n)
          return
        }
        if ((e.key === 'Enter' || e.key === ' ') && (!n.control || n.check)) {
          e.preventDefault()
          n.click()
          return
        }
      }
      const region =
        nearest(n, (i) => i.style.scroll) ?? read().findLast((i) => i.node.style.scroll)?.node
      if (region && !n?.control) {
        const delta = (
          {
            PageDown: region.h,
            PageUp: -region.h,
            Home: -Infinity,
            End: Infinity,
            ArrowUp: -32,
            ArrowDown: 32,
          } as Record<string, number>
        )[e.key]
        if (delta) {
          e.preventDefault()
          scroll(region, region.scrollTop + delta)
        }
      }
    },
    { signal },
  )
  const timer = setInterval(() => {
    if (editor.isConnected && !composing) {
      state.blink = !state.blink
      redraw()
    }
  }, 530)
  return {
    state,
    sync() {
      const n = tree.active
      if (!n) return
      const v = locate(n)
      if (!tree.children.some((root) => root.contains(n))) {
        tree.focus()
        return
      }
      if (!editor.isConnected) return
      if (!composing && editor.value !== n.value) {
        editor.value = n.value
        update()
      }
      if (v) {
        editor.style.left = v.x + 'px'
        editor.style.top = v.y + 'px'
      }
    },
    destroy() {
      controller.abort()
      clearInterval(timer)
      editor.remove()
    },
  }
}
