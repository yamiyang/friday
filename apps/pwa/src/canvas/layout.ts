import { Instance, type Run, type Tree } from './tree'
import { style, type Palette } from './theme'

const inlineTags = new Set([
  'raw',
  'br',
  'a',
  'b',
  'i',
  'strong',
  's',
  'em',
  'del',
  'code',
  'span',
  'u',
])
const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' })
function inline(n: Instance) {
  return (
    n.control ||
    n.type === 'raw' ||
    (!n.style.row &&
      n.children.length > 0 &&
      !['bp-owner', 'bp-metrics', 'bp-gauge', 'personal-contact'].includes(n.parent?.cls ?? '') &&
      !n.has('bp-track') &&
      !n.has('bp-owner') &&
      !n.has('md') &&
      !n.style.gap &&
      n.children.every((x) => inlineTags.has(x.type) && !x.cls))
  )
}
export function textLines(ctx: CanvasRenderingContext2D, n: Instance, width: number) {
  const s = n.style,
    line = s.height,
    one = s.single || n.type === 'input'
  const runs: Run[] = []
  let x = 0,
    y = 0,
    max = 0,
    offset = 0
  const nextLine = () => {
    max = Math.max(max, x)
    x = 0
    y += line
  }
  const add = (owner: Instance, source: string) => {
    ctx.font = owner.style.font
    const measure = (text: string) => ctx.measureText(text).width
    const put = (text: string) => {
      const w = measure(text)
      runs.push({ owner, text, x, y, w, start: offset, end: offset + text.length })
      x += w
      offset += text.length
    }
    if (one && !n.control && measure(source) > width) {
      let value = ''
      for (const { segment } of segments.segment(source)) {
        if (measure(value + segment + '…') > width) break
        value += segment
      }
      put(value + '…')
      return
    }
    const lines = source.split('\n')
    for (let j = 0; j < lines.length; j++) {
      if (j) {
        nextLine()
        offset++
      }
      const part = lines[j]!
      if (one || x + measure(part) <= width + 0.01) {
        put(part)
        continue
      }
      let buf = ''
      for (const { segment } of segments.segment(part)) {
        if ((buf || x) && x + measure(buf + segment) > width) {
          if (buf) put(buf)
          nextLine()
          buf = ''
        }
        buf += segment
      }
      put(buf)
    }
  }
  function visit(node: Instance) {
    if (node.type === 'raw') add(node, node.props.text)
    else if (node.type === 'br') {
      nextLine()
      offset++
    } else node.children.forEach(visit)
  }
  if (n.control)
    add(
      n,
      (n.props.type === 'password' ? '•'.repeat(n.value.length) : n.value) ||
        n.props.placeholder ||
        '',
    )
  else visit(n)
  n.runs = runs
  return { width: Math.max(max, x), height: y + line }
}

export function layout(
  tree: Tree,
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  p: Palette,
  touch: boolean,
) {
  const floats: Instance[] = []
  function prepare(n: Instance) {
    const s = style(n, p, w, touch)
    n.content = []
    if (n.type === 'svg' || s.hidden || n.hidden) return
    for (const child of n.children) {
      if (n.type === 'details' && !n.open && child.type !== 'summary') continue
      if (!inline(n) && child.type === 'raw' && child.props.text === '\n' && n.type !== 'code')
        continue
      prepare(child)
      if (child.hidden || child.style.hidden) continue
      if (child.has('overlay') || child.has('toast')) floats.push(child)
      else n.content.push(child)
    }
  }
  function size(n: Instance, maxW: number, stretch: boolean, height?: number, maxH = Infinity) {
    const s = n.style
    const fixed = s.w || stretch
    let outer = Math.max(0, Math.min(s.w || maxW, maxW))
    const pct = n.props.style?.width
    if (typeof pct === 'string') outer *= parseFloat(pct) / 100
    const width = Math.max(0, outer - s.left - s.right)
    const cap = Math.min(s.maxH, maxH)
    const boxH = s.h || height || 0
    const innerH = Math.max(0, (boxH || cap) - s.top - s.bottom)
    let textHeight = 0
    let usedW = 0,
      usedH = 0
    n.runs = []
    const items = n.content
    if (n.type === 'img') {
      usedW = width
      usedH = n.parent!.style.h - n.parent!.style.top - n.parent!.style.bottom
    } else if (n.check || n.type === 'svg') {
      usedW = width
      usedH = innerH
    } else if (inline(n)) {
      const text = textLines(ctx, n, width)
      usedW = text.width
      textHeight = text.height
      usedH = n.control ? s.height * (n.type === 'textarea' ? n.props.rows || 2 : 1) : text.height
      n.content = []
    } else if (s.grid) {
      const cell = (width - (s.grid - 1) * s.gap) / s.grid
      let rowHeight = 0
      items.forEach((child, i) => {
        if (i && !(i % s.grid)) {
          usedH += rowHeight + s.gap
          rowHeight = 0
        }
        size(child, cell, true)
        child.x = (cell + s.gap) * (i % s.grid)
        child.y = usedH
        rowHeight = Math.max(rowHeight, child.h)
      })
      usedH += rowHeight
      usedW = width
    } else if (s.row) {
      const gaps = Math.max(0, items.length - 1) * s.gap
      const flex = items.reduce((a, b) => a + b.style.flex, 0)
      let available = Math.max(0, width - gaps)
      const rowHeight = s.align === 'stretch' && boxH ? innerH : undefined
      const rank = (i: Instance) =>
        i.style.w || i.has('msg-actions') || i.has('icon-btn') || i.type === 'button'
          ? 0
          : i.has('msg-content') || i.type === 'raw'
            ? 2
            : 1
      const order = [...items].sort((a, b) => rank(a) - rank(b))
      for (const child of order) {
        if (child.style.flex) continue
        size(child, available, false, rowHeight)
        available = Math.max(0, available - child.w)
      }
      for (const child of items) {
        if (!child.style.flex) continue
        const share = (available * child.style.flex) / flex
        size(child, n.has('bp-rhythm') ? Math.min(share, 32) : share, true, rowHeight)
      }
      usedW = gaps + items.reduce((a, b) => a + b.w, 0)
      usedH = items.reduce((a, b) => Math.max(a, b.h), 0)
    } else {
      const grow = items.reduce((a, b) => a + b.style.flex, 0)
      const fill = s.align === 'stretch' && !!fixed
      usedH = s.gap * Math.max(0, items.length - 1)
      for (const child of items) {
        const f = child.style
        usedH += f.mt + f.mb
        if (f.flex && boxH) continue
        const limit = child.has('msg-line')
          ? w <= 760
            ? width * 0.92
            : Math.min(width * 0.86, 640)
          : width
        const max = child.has('dialog')
          ? innerH
          : child.has('dialog-body')
            ? innerH - usedH
            : Infinity
        size(child, limit, fill && !child.has('qr') && !child.has('load-more'), undefined, max)
        usedW = Math.max(usedW, child.w)
        usedH += child.h
      }
      const remaining = Math.max(0, innerH - usedH)
      for (const child of items) {
        if (child.style.flex && boxH) {
          size(child, width, fill, (remaining * child.style.flex) / grow)
          usedH += child.h
          usedW = Math.max(usedW, child.w)
        } else if (!fill && child.w < usedW && s.align === 'stretch' && !child.style.w) {
          size(child, usedW, true)
        }
      }
    }
    n.w = fixed || n.control ? outer : Math.min(outer, usedW + s.left + s.right)
    const natural = usedH + s.top + s.bottom
    n.h = Math.min(cap, Math.max(s.minH, boxH || natural))
    n.scrollHeight = Math.max(n.h, natural, textHeight + s.top + s.bottom)
    if (n.anchor !== undefined) {
      n.scrollTop = n.scrollHeight - n.anchor
      n.anchor = undefined
    }
    if (s.scroll) n.scrollTop = Math.min(Math.max(n.scrollTop, 0), n.scrollHeight - n.h)
    const iw = n.w - s.left - s.right,
      ih = n.h - s.top - s.bottom
    const spare = Math.max(0, s.row ? iw - usedW : ih - usedH)
    if (n.runs.length) {
      const ends = new Map<number, number>()
      for (const r of n.runs) ends.set(r.y, r.x + r.w)
      for (const r of n.runs) {
        const gap = iw - ends.get(r.y)!
        r.x += s.left + (s.textAlign === 'right' ? gap : s.textAlign === 'center' ? gap / 2 : 0)
        r.y += s.top
      }
      return
    }
    let cursor = s.justify === 'center' ? spare / 2 : s.justify === 'end' ? spare : 0
    for (const child of n.has('msg-line') && n.parent?.has('mine') ? [...items].reverse() : items) {
      if (!s.grid) {
        const cross = s.row ? ih - child.h : iw - child.w
        const pos =
          s.align === 'end'
            ? cross
            : s.align === 'center' || child.has('qr') || child.has('load-more')
              ? cross / 2
              : 0
        if (s.row && n.type === 'summary' && child.type === 'small') cursor += spare
        if (!s.row) cursor += child.style.mt
        child.x = s.row ? cursor : pos
        child.y = s.row ? pos : cursor
        cursor += (s.row ? child.w : child.h + child.style.mb) + s.gap
        if (s.justify === 'between' && items.length > 1) cursor += spare / (items.length - 1)
      }
      child.x += s.left
      child.y += s.top
    }
  }
  for (const n of tree.children) {
    prepare(n)
    n.x = n.y = 0
    size(n, w, true, h)
  }
  for (const n of floats) {
    if (n.has('toast')) {
      size(n, w, false)
      n.x = (w - n.w) / 2
      n.y = h - 88 - n.h
    } else {
      n.x = n.y = 0
      size(n, w, true, h)
    }
  }
  return [...tree.children, ...floats]
}
