import { component } from '@kinyo/ui'
import { palette, SANS } from '../theme'

export interface ScrollMarker {
  text: string
}

export interface ScrollIndicator {
  setMarkers(markers: readonly ScrollMarker[]): void
  pointer(y: number, height: number): number
  leave(): number
}

const PAD = 8
const GAP = 10
const RAIL_WIDTH = 40
const TICK_LEFT = 8
const TICK_WIDTH = 6
const HOVER_WIDTH = 18
const HOVER_SPREAD = 3
const TICK_HEIGHT = 2
const FADE = 44

/** One tick per user message. The rail is centered while it fits, newest at the
 *  bottom, and older ticks fade off the top when the conversation grows past it.
 *  Hovering a tick grows it to the right and opens a preview card. */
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
      const old = widths
      widths = Array<number>(count).fill(0)
      widths.splice(0, Math.min(old.length, count), ...old.slice(0, count))
      targets = Array<number>(count).fill(0)
    }

    function step(now: number) {
      frame = 0
      const dt = previous ? Math.min(0.032, Math.max(0.001, (now - previous) / 1000)) : 1 / 60
      previous = now
      const k = 1 - Math.exp(-18 * dt)
      let moving = false
      for (let i = 0; i < count; i++) {
        const target = targets[i]!
        const width = widths[i]!
        const next = width + (target - width) * k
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
      if (next === hovered) return next
      hovered = next
      ensure()
      for (let i = 0; i < count; i++)
        targets[i] = hovered >= 0 ? Math.max(0, 1 - Math.abs(i - hovered) / HOVER_SPREAD) : 0
      start()
      return next
    }

    function bounds(height: number) {
      const total = Math.max(0, count - 1) * GAP
      const usable = height - PAD * 2
      const start = total <= usable ? (height - total) / 2 : height - PAD - total
      return { start, total }
    }

    const indicator = scope.props.indicator
    const report = indicator.setMarkers
    indicator.setMarkers = (next) => {
      report(next)
      const clamped = next.length
      if (clamped === count) return
      count = clamped
      hovered = -1
      ensure()
      void scope.invalidate()
    }
    indicator.pointer = (y, height) => {
      if (!count) return hover(-1)
      const { start } = bounds(height)
      const index = Math.round((y - start) / GAP)
      if (index < 0 || index >= count) return hover(-1)
      return hover(index)
    }
    indicator.leave = () => hover(-1)
    scope.onCleanup(stop)

    return (b) => {
      const { width, height } = scope.node.config
      const ctx = b.ctx
      ctx.save()
      ctx.scale(scope.node.PR, scope.node.PR)
      ctx.clearRect(0, 0, width, height)
      if (!count) {
        ctx.restore()
        return
      }
      const c = palette.value
      const { start } = bounds(height)
      for (let i = 0; i < count; i++) {
        const y = start + i * GAP
        if (y < 0) continue
        const fade = Math.max(0, Math.min(1, y / FADE))
        const amount = widths[i]!
        const w = TICK_WIDTH + (HOVER_WIDTH - TICK_WIDTH) * amount
        ctx.globalAlpha = fade
        ctx.fillStyle = amount > 0.02 ? c.muted : c.lineStrong
        ctx.fillRect(TICK_LEFT, y - TICK_HEIGHT / 2, w, TICK_HEIGHT)
      }
      ctx.globalAlpha = 1
      ctx.restore()
    }
  },
  { width: RAIL_WIDTH, height: 24 },
)
