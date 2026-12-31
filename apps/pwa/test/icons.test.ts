import type { IconNode } from 'lucide'
import { expect, it } from 'vitest'
import { iconPath } from '../src/lib/icons'

it('joins basic shapes into one path and reuses it', () => {
  const icon: IconNode = [
    ['path', { d: 'm1 2h3' }],
    ['line', { x1: 1, y1: 2, x2: 3, y2: 4 }],
    ['circle', { cx: 5, cy: 5, r: 2 }],
    ['rect', { width: 8, height: 6, ry: 1 }],
  ]
  expect(iconPath(icon)).toBe(
    'M0 0m1 2h3' +
      'M1 2L3 4' +
      'M3 5a2 2 0 1 0 4 0a2 2 0 1 0 -4 0' +
      'M1 0h6a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-6a1 1 0 0 1 -1 -1v-4a1 1 0 0 1 1 -1z',
  )
  expect(iconPath(icon)).toBe(iconPath(icon))
})

it('refuses a shape it cannot draw', () => {
  expect(() => iconPath([['ellipse', { rx: 1 }]])).toThrow('Unsupported icon shape: ellipse')
})
