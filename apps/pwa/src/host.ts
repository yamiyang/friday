import { createApp, type Child } from '@kinyo/ui'
import { dark, syncChatTheme, viewport } from './theme'

const element = (id: string) => document.getElementById(id)!
let opener: Element | null = null

/** Put the main canvas out of reach while the dialog canvas is open. */
export function showLayer(title: string) {
  const layer = element('layer')
  layer.setAttribute('aria-label', title)
  opener = document.activeElement
  element('stage').inert = true
  layer.hidden = false
  layer.querySelector('canvas')!.focus({ preventScroll: true })
  return () => {
    layer.hidden = true
    element('stage').inert = false
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
  }
}

/** Canvas semantics have no live regions, so status changes are spoken from the page. */
export function announce(text: string) {
  element('live').textContent = text
}

let selected: () => string
/** Whether text on the main canvas is selected. */
export const selecting = () => selected() !== ''

/** One application per canvas. Both share the same signals. */
export function mountCanvases(main: Child, layer: Child) {
  const scheme = matchMedia('(prefers-color-scheme: dark)')
  const view = window.visualViewport!
  function measure() {
    dark.value = scheme.matches
    syncChatTheme()
    const width = Math.round(view.width)
    const height = Math.round(view.height)
    const old = viewport.value
    if (old.width !== width || old.height !== height) viewport.value = { width, height }
  }
  measure()
  // Kinyo can mirror the drawn controls into the page. Only tests ask for it.
  const semantics = 'fridaySemantics' in window
  const apps = [main, layer].map((root, i) => {
    const canvas = element(i ? 'layer' : 'stage').querySelector('canvas')!
    const app = createApp(canvas, { ...viewport.value, pixelRatio: devicePixelRatio, semantics })
    app.render(root)
    return app
  })
  selected = apps[0]!.selectedText
  function resize() {
    measure()
    const { width, height } = viewport.value
    for (const app of apps) app.resize(width, height, devicePixelRatio)
  }
  const events = new AbortController()
  const { signal } = events
  window.addEventListener('resize', resize, { signal })
  view.addEventListener('resize', resize, { signal })
  scheme.addEventListener('change', measure, { signal })
  return () => {
    events.abort()
    for (const app of apps) app.unmount()
  }
}
