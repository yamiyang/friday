import { Element, Muser, RootRenderer } from 'muser'
import { Tree } from './tree'
import { layout } from './layout'
import { palette } from './theme'
import { paint, type Hit, type Input } from './paint'
import { interact } from './input'
import { reconcilerRoot } from './reconciler'

type Frame = {
  tree: Tree
  input: Input
  refresh: () => void
  time: number
  dark: boolean
  touch: boolean
}
class ChatStage extends Element<Frame> {
  hits: Hit[] = []
  override render() {
    return new RootRenderer((canvas) => {
      const { tree, input, refresh, time, dark, touch } = this.props
      const { width, height, pixelRatio } = this.config
      const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
      ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
      const colors = palette(dark)
      const roots = layout(tree, ctx, width, height, colors, touch)
      const frame = paint(ctx, roots, width, height, colors, input, refresh, time, pixelRatio)
      this.hits = frame.hits
      if (frame.animating && time) refresh()
    })
  }
}
export function createRoot(host: HTMLElement) {
  const canvas = document.createElement('canvas')
  canvas.tabIndex = 0
  canvas.setAttribute('role', 'application')
  canvas.setAttribute('aria-label', 'Friday Chat')
  canvas.dataset.muser = 'friday'
  host.replaceChildren(canvas)
  const tree = new Tree()
  const stage = new ChatStage({ canvas, alpha: false, passiveWheel: true, cache: false })
  const app = new Muser([stage])
  // Canvas automation can address visible controls by geometry. Never return field values,
  // raw event handlers, or a reference to the conversation tree.
  Object.defineProperty(canvas, 'regions', {
    value: () =>
      stage.hits
        .filter((h) => !h.run)
        .map(({ x, y, w, h, node: n }) => ({
          x,
          y,
          w,
          h,
          type: n.type,
          cls: n.cls,
          id: n.props['data-testid'],
          agent: n.props['data-agent-id'],
          role: n.props.role,
          label: n.props['aria-label'] || n.props.alt || (n.type === 'button' ? n.text.trim() : ''),
          modal: !!n.closest('overlay'),
          disabled: n.disabled,
        })),
  })
  const theme = matchMedia('(prefers-color-scheme: dark)')
  const touch = matchMedia('(hover:none)')
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  let pending = 0
  function refresh() {
    if (!pending && !stage.disposed) pending = requestAnimationFrame(draw)
  }
  const input = interact(canvas, tree, canvas.getContext('2d')!, () => stage.hits, refresh)
  function draw() {
    pending = 0
    const viewport = window.visualViewport
    const width = viewport?.width ?? innerWidth,
      height = viewport?.height ?? innerHeight
    stage.resize(width, height, devicePixelRatio)
    app.render({
      tree,
      refresh,
      input: input.state,
      time: motion.matches ? 0 : performance.now(),
      dark: theme.matches,
      touch: touch.matches,
    })
    input.sync()
  }
  tree.commit = refresh
  const root = reconcilerRoot(tree, console.error)
  const events = new AbortController()
  const options = { signal: events.signal }
  window.addEventListener('resize', refresh, options)
  window.visualViewport?.addEventListener('resize', refresh, options)
  for (const media of [theme, touch, motion]) media.addEventListener('change', refresh, options)
  return {
    render: root.render,
    unmount() {
      root.unmount()
      events.abort()
      input.destroy()
      cancelAnimationFrame(pending)
      app.destroy()
      canvas.remove()
    },
  }
}
