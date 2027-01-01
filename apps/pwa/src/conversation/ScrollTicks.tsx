import { component } from '@kinyo/ui'
import { palette } from '../theme'

export interface ScrollIndicator {
  setCount(count: number): void
  pointer(y: number, height: number): void
  leave(): void
  count?: number
}

const PAD = 8
const GAP = 10
const TICK_WIDTH = 6
const HOVER_WIDTH = 22
const TICK_HEIGHT = 2
const FADE = 44

/** One tick per user message: the newest sits at the bottom, older ticks fade
 *  off the top when the conversation outgrows the rail. Hovering a tick grows
 *  it smoothly instead of switching state. */
export const ScrollTicks = component<{ indicator: ScrollIndicator }>(
  'layer',
  (scope) => {
    let count = 0
    let hovered = -1
    let widths: number[] = []
    let targets: number[] = []
    let frame = 0
    let previous = 0

    function stop() {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      previous = 0
    }

    function ensure() {
      if (widths.length === count) return
      widths = Array.from({ length: count }, (_, i) => widths[i] ?? 0)
      targets = Array.from({ length: count }, (_, i) => (i === hovered ? 1 : 0))
    }

    function step(now: number) {
      frame = 0
      const dt = previous ? Math.min(0.032, Math.max(0.001, (now - previous) / 1000)) : 1 / 60
      previous = now
      const k = 1 - Math.exp(-18 * dt)
      let moving = false
      for (let i = 0; i < count; i++) {
        const target = targets[i] ?? 0
        const next = (widths[i] ?? 0) + (target - (widths[i] ?? 0)) * k
        widths[i] = Math.abs(target - next) < 0.002 ? target : next
        if (widths[i] !== target) moving = true
      }
      void scope.invalidate()
      if (moving) frame = requestAnimationFrame(step)
      else previous = 0
    }

    function start() {
      if (frame) return
      previous = 0
      frame = requestAnimationFrame(step)
    }

    function hover(next: number) {
      if (next === hovered) return
      hovered = next
      ensure()
      for (let i = 0; i < count; i++) targets[i] = i === hovered ? 1 : 0
      start()
    }

    const indicator = scope.props.indicator
    const report = indicator.setCount
    indicator.setCount = (next) => {
      report(next)
      const clamped = Math.max(0, Math.floor(next))
      if (clamped === count) return
      count = clamped
      if (hovered >= count) hovered = -1
      ensure()
      void scope.invalidate()
    }
    indicator.pointer = (y, height) => {
      if (!count) return hover(-1)
      const bottom = height - PAD
      const offset = Math.round((bottom - y) / GAP)
      const index = count - 1 - offset
      if (index < 0 || index >= count) return hover(-1)
      const tickY = bottom - (count - 1 - index) * GAP
      if (tickY < PAD || Math.abs(tickY - y) > GAP / 2) return hover(-1)
      hover(index)
    }
    indicator.leave = () => hover(-1)
    if (indicator.count !== undefined) {
      count = Math.max(0, Math.floor(indicator.count))
      ensure()
    }
    scope.onCleanup(stop)

    return (b) => {
      const { width, height } = scope.node.config
      const ctx = b.ctx
      ctx.save()
      ctx.scale(scope.node.PR, scope.node.PR)
      ctx.clearRect(0, 0, width, height)
      if (!count || height <= PAD * 2) {
        ctx.restore()
        return
      }
      const c = palette.value
      const center = width / 2
      const bottom = height - PAD
      for (let i = 0; i < count; i++) {
        const y = bottom - (count - 1 - i) * GAP
        if (y < PAD) continue
        const fade = Math.min(1, (y - PAD) / FADE)
        if (fade <= 0) continue
        const amount = widths[i] ?? 0
        const w = TICK_WIDTH + (HOVER_WIDTH - TICK_WIDTH) * amount
        ctx.globalAlpha = fade
        ctx.fillStyle = amount > 0.02 ? c.muted : c.lineStrong
        ctx.fillRect(center - w / 2, y - TICK_HEIGHT / 2, w, TICK_HEIGHT)
      }
      ctx.globalAlpha = 1
      ctx.restore()
    }
  },
  { width: 24, height: 24 },
)
