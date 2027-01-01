import { component } from '@kinyo/ui'
import { palette } from '../theme'

export interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export interface ScrollIndicator {
  notify(metrics: ScrollMetrics): void
  last?: ScrollMetrics
}

const PAD = 8
const GAP = 28
const TICK_WIDTH = 12
const THUMB_WIDTH = 18
const TICK_HEIGHT = 2
const THUMB_HEIGHT = 3

/** A quiet Codex-style scroll rail: evenly spaced ticks and a spring-driven thumb. */
export const ScrollTicks = component<{ indicator: ScrollIndicator }>(
  'layer',
  (scope) => {
    let target = 0
    let current = 0
    let velocity = 0
    let visible = false
    let frame = 0
    let previous = 0

    function stop() {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      previous = 0
    }

    function step(now: number) {
      frame = 0
      const dt = previous ? Math.min(0.032, Math.max(0.001, (now - previous) / 1000)) : 1 / 60
      previous = now
      // Critically damped spring: retargeting keeps the thumb's velocity, so
      // reversing direction or landing at the end never snaps.
      const stiffness = 190
      const damping = 28
      const acceleration = (target - current) * stiffness - velocity * damping
      velocity += acceleration * dt
      current += velocity * dt
      const settled = Math.abs(target - current) < 0.0005 && Math.abs(velocity) < 0.002
      if (settled) {
        current = target
        velocity = 0
      }
      void scope.invalidate()
      if (!settled) frame = requestAnimationFrame(step)
      else previous = 0
    }

    function start() {
      if (frame) return
      previous = 0
      frame = requestAnimationFrame(step)
    }

    function notify(metrics: ScrollMetrics) {
      const range = metrics.scrollHeight - metrics.clientHeight
      const nextVisible = range > 1
      const nextTarget = nextVisible ? Math.max(0, Math.min(1, metrics.scrollTop / range)) : 0
      if (!nextVisible) {
        visible = false
        target = 0
        stop()
        current = 0
        velocity = 0
        void scope.invalidate()
        return
      }
      visible = true
      target = nextTarget
      start()
    }
    const indicator = scope.props.indicator
    const report = indicator.notify
    indicator.notify = (metrics) => {
      report(metrics)
      notify(metrics)
    }
    if (indicator.last) notify(indicator.last)
    scope.onCleanup(stop)

    return (b) => {
      const { width, height } = scope.node.config
      const ctx = b.ctx
      ctx.save()
      ctx.scale(scope.node.PR, scope.node.PR)
      ctx.clearRect(0, 0, width, height)
      if (!visible || height <= PAD * 2) {
        ctx.restore()
        return
      }
      const c = palette.value
      const usable = height - PAD * 2
      const count = Math.max(2, Math.floor(usable / GAP) + 1)
      const step = count > 1 ? usable / (count - 1) : 0
      const center = width - 10
      ctx.fillStyle = c.lineStrong
      for (let i = 0; i < count; i++) {
        const y = PAD + i * step
        ctx.fillRect(center - TICK_WIDTH / 2, y - TICK_HEIGHT / 2, TICK_WIDTH, TICK_HEIGHT)
      }
      const y = PAD + current * usable
      ctx.fillStyle = c.muted
      ctx.fillRect(center - THUMB_WIDTH / 2, y - THUMB_HEIGHT / 2, THUMB_WIDTH, THUMB_HEIGHT)
      ctx.restore()
    }
  },
  { width: 24, height: 24 },
)
