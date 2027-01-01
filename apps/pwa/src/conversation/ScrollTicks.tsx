import { component } from '@kinyo/ui'
import { palette, SANS } from '../theme'

export interface ScrollMarker {
  text: string
}

export interface ScrollIndicator {
  setMarkers(markers: readonly ScrollMarker[]): void
  pointer(y: number, height: number): number
  leave(): number
  markers?: readonly ScrollMarker[]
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
    let markers: readonly ScrollMarker[] = []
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
      targets = Array.from({ length: count }, (_, i) => (hovered >= 0 ? Math.max(0, 1 - Math.abs(i - hovered) / HOVER_SPREAD) : 0))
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
      markers = next
      const clamped = next.length
      if (clamped === count) return
      count = clamped
      if (hovered >= count) hovered = -1
      ensure()
      void scope.invalidate()
    }
    indicator.pointer = (y, height) => {
      if (!count) return hover(-1)
      const { start } = bounds(height)
      const index = Math.round((y - start) / GAP)
      if (index < 0 || index >= count) return hover(-1)
      const tickY = start + index * GAP
      if (tickY < 0 || Math.abs(tickY - y) > GAP / 2) return hover(-1)
      return hover(index)
    }
    indicator.leave = () => hover(-1)
    if (indicator.markers) {
      markers = indicator.markers
      count = markers.length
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
      const { start } = bounds(height)
      for (let i = 0; i < count; i++) {
        const y = start + i * GAP
        if (y < 0 || y > height) continue
        const fade = Math.min(1, y / FADE)
        if (fade <= 0) continue
        const amount = widths[i] ?? 0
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
