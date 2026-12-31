// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createRoot } from '../src/canvas/root'
import { useState } from 'react'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})
it.each([false, true])(
  'paints on one real surface and dispatches a pointer click without mounting JSX as HTML, reduce motion %s',
  async (reduce) => {
    const paint = vi.fn()
    const ctx = new Proxy(
      {
        measureText: (s: string) => ({
          width: s.length * 10,
          fontBoundingBoxAscent: 12,
          fontBoundingBoxDescent: 3,
        }),
        fillText: paint,
      },
      { get: (t, k) => Reflect.get(t, k) ?? vi.fn() },
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    )
    vi.stubGlobal('matchMedia', () => ({
      matches: reduce,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const host = document.createElement('div')
    document.body.append(host)
    function View() {
      const [title, set] = useState('Hello')
      return (
        <div className="app">
          <aside className="sidebar">
            <button className="btn" onClick={() => set('World')}>
              {title}
            </button>
            <button aria-label="second">
              <svg className="spin" />
            </button>
          </aside>
        </div>
      )
    }
    const root = createRoot(host)
    root.render(<View />)
    await vi.waitFor(() =>
      expect(paint).toHaveBeenCalledWith('Hello', expect.any(Number), expect.any(Number)),
    )
    const canvas = host.querySelector('canvas')!
    expect(host.querySelector('button,div,aside,svg,img')).toBeNull()
    expect(
      (canvas as HTMLCanvasElement & { regions(): { label: string }[] })
        .regions()
        .map((b) => b.label),
    ).toContain('Hello')
    expect(host.textContent).toBe('')
    for (const type of ['pointerdown', 'pointerup'])
      canvas.dispatchEvent(new PointerEvent(type, { clientX: 140, clientY: 15, bubbles: true }))
    await vi.waitFor(() =>
      expect(paint).toHaveBeenCalledWith('World', expect.any(Number), expect.any(Number)),
    )
    root.unmount()
    expect(host.childElementCount).toBe(0)
  },
)
