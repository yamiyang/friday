import type { Instance, Rect, Run } from './tree'
import type { Palette } from './theme'
type C = CanvasRenderingContext2D
export type Hit = Rect & { node: Instance; left: number; top: number; run?: Run }
export type Input = {
  from: number
  to: number
  blink: boolean
  keyboard: boolean
  selection?: { node: Instance; start: number; end: number }
}
const tau = Math.PI * 2
function glyph(g: C, n: Instance, time: number) {
  g.translate(n.w / 2, n.h / 2)
  if (n.has('spin')) g.rotate(time / 175)
  if (n.closest('details')?.open) {
    if (n.has('caret')) g.rotate(Math.PI / 2)
    if (n.closest('bp-expand')) g.rotate(Math.PI)
  }
  g.scale(n.w / 24, n.h / 24)
  g.translate(-12, -12)
  g.lineCap = 'round'
  g.lineJoin = 'round'
  g.lineWidth = Number(n.props.strokeWidth)
  g.strokeStyle = n.style.color
  for (const child of n.children) {
    const a = child.props
    if (a.d) {
      g.stroke(new Path2D(a.d))
      continue
    }
    g.beginPath()
    if (child.type === 'circle') g.arc(+a.cx, +a.cy, +a.r, 0, tau)
    if (child.type === 'rect') g.roundRect(+a.x, +a.y, +a.width, +a.height, Number(a.rx) || 0)
    if (child.type === 'line') {
      g.moveTo(+a.x1, +a.y1)
      g.lineTo(+a.x2, +a.y2)
    }
    if (a.points) {
      const coords = a.points.split(/[ ,]+/).map(Number)
      for (let i = 0; i < coords.length; i += 2) g.lineTo(coords[i], coords[i + 1])
      if (child.type === 'polygon') g.closePath()
    }
    g.stroke()
  }
}

function background(g: C, n: Instance, p: Palette, input: Input, ratio: number) {
  const s = n.style,
    { w, h } = n
  const round = (off = 0) => {
    g.beginPath()
    const r = Math.max(0, s.radius - off)
    g.roundRect(
      off,
      off,
      Math.max(0, w - 2 * off),
      Math.max(0, h - 2 * off),
      n.has('main') ? [r, r, 0, 0] : r,
    )
  }
  let bg: string | CanvasGradient = s.bg
  if (n.has('bp-hero') || n.has('bp-night')) {
    const gradient = g.createLinearGradient(0, 0, w, h)
    gradient.addColorStop(
      0,
      'color-mix(in srgb,' +
        (n.has('bp-night') ? p.indigo + ' 13%' : p.jade + ' 10%') +
        ',' +
        p.surface +
        ')',
    )
    gradient.addColorStop(1, p.surface)
    bg = gradient
  }
  if (n.has('bp-gauge')) {
    const end = Number(n.props.style.background.match(/([.\d]+)%/)[1]) / 100
    g.fillStyle = p.line
    g.beginPath()
    g.arc(w / 2, h / 2, w / 2, 0, tau)
    g.fill()
    g.fillStyle = p.jade
    g.beginPath()
    g.moveTo(w / 2, h / 2)
    g.arc(w / 2, h / 2, w / 2, -Math.PI / 2, end * tau - Math.PI / 2)
    g.fill()
  }
  if (n.has('overlay')) {
    // Two source-over passes preserve the 25% scrim across the light and dark
    // surface colors when the canvas rounds premultiplied channels to bytes.
    const dark = p.bg === '#111111'
    const alpha = (dark ? 24 : 2) / 255
    const ink = dark ? '21,21,21' : '21,21,19'
    for (const amount of [alpha, 1 - 0.75 / (1 - alpha)]) {
      g.fillStyle = 'rgba(' + ink + ',' + amount + ')'
      g.fillRect(0, 0, w, h)
    }
  }
  if (n.has('conn-dot')) {
    round(-3)
    g.fillStyle = s.bg + '2b'
    g.fill()
  }
  if (n === n.tree.active && (input.keyboard || n.control) && !n.closest('composer')) {
    round(-3)
    g.strokeStyle = p.fg + '44'
    g.lineWidth = 2
    g.stroke()
  }
  if (bg) {
    g.save()
    if (n.has('dialog') || n.has('toast')) {
      g.shadowColor = p.bg === '#111111' ? '#00000073' : '#1c1c1a14'
      g.shadowOffsetY = 12 * ratio
      g.shadowBlur = 32 * ratio
    }
    g.fillStyle = bg
    if (s.radius) {
      round()
      g.fill()
    } else g.fillRect(0, 0, w, h)
    g.restore()
  }
  if (s.stroke && w && h) {
    round(0.5)
    g.strokeStyle = s.stroke
    g.lineWidth = 1
    g.stroke()
    if (n.has('main')) {
      g.fillStyle = s.bg
      g.fillRect(1, h - 1, w - 2, 1)
    }
  }
  g.fillStyle = p.line
  if (
    n.has('side-head') ||
    n.has('chat-head') ||
    n.has('dialog-head') ||
    n.has('request-banner') ||
    n.type === 'td' ||
    n.type === 'th'
  )
    g.fillRect(0, h - 1, w, 1)
  if (
    n.has('composer') ||
    n.has('personal-remote') ||
    n.has('bp-expand') ||
    (n.type === 'li' && n.closest('personal-list'))
  )
    g.fillRect(0, 0, w, 1)
  if (n.has('quote') || n.has('bp-note') || n.type === 'blockquote') {
    g.fillStyle = n.has('bp-note') ? p.jade : s.color
    g.fillRect(0, 0, 2, h)
  }
  if (n.has('day')) {
    const end = (w - n.runs[0]!.w) / 2 - 12
    g.fillRect(0, Math.floor(h / 2), end, 1)
    g.fillRect(w - end, Math.floor(h / 2), end, 1)
  }
  if (n.type === 'summary' && n.closest('chat-form')) {
    g.font = s.font
    g.fillStyle = s.color
    g.fillText(n.parent?.open ? '▼' : '▶', 0, s.size)
  }
  if (n.type === 'li' && n.closest('md')) {
    g.fillStyle = s.color
    g.font = s.font
    g.fillText(
      n.parent?.type === 'ol' ? String(n.parent.children.indexOf(n) + 1) + '.' : '•',
      1,
      s.size,
    )
  }
  if (s.grip) {
    g.strokeStyle = p.muted
    g.beginPath()
    for (const length of [4, 7]) {
      g.moveTo(w - 2, h - length)
      g.lineTo(w - length, h - 2)
    }
    g.stroke()
  }
  if (n.check && (n.props.checked ?? n.checked)) {
    round(3)
    g.fillStyle = p.fg
    g.fill()
  }
}

function intersect(box: Rect, viewport: Rect) {
  const x = Math.max(box.x, viewport.x),
    y = Math.max(box.y, viewport.y)
  return {
    x,
    y,
    w: Math.min(box.x + box.w, viewport.x + viewport.w) - x,
    h: Math.min(box.y + box.h, viewport.y + viewport.h) - y,
  }
}
export function paint(
  g: C,
  roots: Instance[],
  width: number,
  height: number,
  p: Palette,
  input: Input,
  refresh: () => void,
  time: number,
  ratio = 1,
) {
  const hits: Hit[] = []
  g.fillStyle = p.bg
  g.fillRect(0, 0, width, height)
  let animating = false
  function draw(n: Instance, left: number, top: number, view: Rect) {
    const x = n.x + left,
      y = n.y + top,
      s = n.style
    const box = intersect({ x, y, w: n.w, h: n.h }, view)
    if (box.w <= 0 || box.h <= 0) return
    hits.push({ ...box, node: n, left: x, top: y })
    g.save()
    g.translate(x, y)
    g.globalAlpha *= s.alpha
    background(g, n, p, input, ratio)
    if (n.type === 'svg') {
      if (n.has('spin')) animating = true
      glyph(g, n, time)
    } else if (n.type === 'img') {
      if (n.image?.src !== n.props.src && /^data:image\/(svg\+xml|png)/.test(n.props.src)) {
        const img = (n.image = new Image())
        img.onload = refresh
        img.onerror = () => n.props.onError?.()
        img.src = n.props.src
      }
      if (n.image?.naturalWidth)
        g.drawImage(n.image, s.left, s.top, n.w - s.left - s.right, n.h - s.top - s.bottom)
    }
    if (s.scroll || n.control || n.has('avatar') || n.has('dialog') || s.single) {
      view = box
      g.beginPath()
      g.roundRect(0, 0, n.w, n.h, s.radius)
      g.clip()
    }
    const focused = n.tree.active === n
    const editing = focused && n.control
    const caret = n.runs.find((r) => input.to >= r.start && input.to <= r.end)
    if (editing && caret && !n.manualScroll) {
      g.font = s.font
      const cx = g.measureText(caret.text.slice(0, input.to - caret.start)).width
      n.scrollLeft = Math.max(
        0,
        Math.min(cx, Math.max(n.scrollLeft, cx - n.w + s.left + s.right + 2)),
      )
      n.scrollTop = Math.max(
        0,
        Math.min(caret.y - s.top, Math.max(n.scrollTop, caret.y + s.height + s.bottom - n.h)),
      )
    }
    g.translate(-n.scrollLeft, -n.scrollTop)
    for (const r of n.runs) {
      const f = r.owner.style
      const placeholder = n.control && !n.value
      g.font = f.font
      const m = g.measureText(r.text || 'M')
      const base =
        r.y +
        Math.floor(
          (Math.round(s.height) - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2,
        ) +
        m.fontBoundingBoxAscent
      const pos = (i: number) =>
        r.x + g.measureText(r.text.slice(0, Math.max(0, i - r.start))).width
      const selection = editing
        ? { start: input.from, end: input.to }
        : input.selection?.node === n
          ? input.selection
          : undefined
      if (selection && selection.start < r.end && selection.end > r.start) {
        g.fillStyle = '#5594f455'
        g.fillRect(pos(selection.start), r.y, pos(selection.end) - pos(selection.start), s.height)
      }
      g.fillStyle = placeholder ? p.muted : f.color
      g.fillText(r.text, r.x, base)
      if (r.owner.closest('a')) g.fillRect(r.x, base + 2, r.w, 1)
      if (r.owner.closest('del')) g.fillRect(r.x, base - f.size * 0.35, r.w, 1)
      if (editing && r === caret && input.blink && input.from === input.to) {
        g.fillStyle = p.fg
        g.fillRect(pos(input.to), r.y, 1.25, s.height)
      }
      const line = intersect(
        { x: x + r.x - n.scrollLeft, y: y + r.y - n.scrollTop, w: r.w, h: s.height },
        view,
      )
      if (line.w > 0 && line.h > 0) hits.push({ ...line, node: r.owner, run: r, left: x, top: y })
    }
    g.restore()
    if (n.content.length) {
      g.save()
      g.globalAlpha *= s.alpha
      if (s.scroll || n.has('avatar') || n.has('dialog')) {
        g.beginPath()
        g.roundRect(x, y, n.w, n.h, s.radius)
        g.clip()
      }
      for (const child of n.content) draw(child, x - n.scrollLeft, y - n.scrollTop, view)
      g.restore()
    }
  }
  for (const root of roots) draw(root, 0, 0, { x: 0, y: 0, w: width, h: height })
  return { hits, animating }
}
