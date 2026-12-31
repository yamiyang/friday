import type { IconNode } from 'lucide'

const paths = new Map<IconNode, string>()
const circle = (x: number, y: number, r: number) =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`

/** Motmot's Icon draws one SVG path. Lucide icons can also contain basic shapes. */
export function iconPath(icon: IconNode): string {
  let path = paths.get(icon)
  if (path !== undefined) return path
  path = icon
    .map(([tag, attributes]) => {
      const n = (key: string) => Number(attributes[key] ?? 0)
      switch (tag) {
        case 'path':
          // A leading "m" is absolute only at the start of a path, not after another shape.
          return String(attributes.d).replace(/^m/, 'M0 0m')
        case 'circle':
          return circle(n('cx'), n('cy'), n('r'))
        case 'line':
          return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`
        case 'rect': {
          const [x, y, w, h, r] = [n('x'), n('y'), n('width'), n('height'), n('rx') || n('ry')]
          const corner = (dx: number, dy: number) => `a${r} ${r} 0 0 1 ${dx} ${dy}`
          return `M${x + r} ${y}h${w - 2 * r}${corner(r, r)}v${h - 2 * r}${corner(-r, r)}h${2 * r - w}${corner(-r, -r)}v${2 * r - h}${corner(r, -r)}z`
        }
        default:
          throw new Error('Unsupported icon shape: ' + tag)
      }
    })
    .join('')
  paths.set(icon, path)
  return path
}
