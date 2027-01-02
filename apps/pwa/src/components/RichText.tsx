import { component, typographyTier, type FontSize, type Style } from '@kinyo/ui'
import { drawRuns, layoutText } from '@kinyo/ui/text'
import { MONO, palette, SANS } from '../theme'

export interface Run {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
  strike?: boolean
  href?: string
}
interface RichProps {
  runs: readonly Run[]
  size: FontSize
  weight: number
  color: string
  code: string
}

const LINE = 1.55
const fontOf = (run: Run, size: number, weight: number) =>
  `${run.italic ? 'italic ' : ''}${run.bold ? 700 : weight} ${size}px ${run.code ? MONO : SANS}`

let ruler: CanvasRenderingContext2D | undefined
const layouts = new WeakMap<readonly Run[], { id: string; box: ReturnType<typeof layoutText> }>()
/** Kinyo measures on every commit and again to paint. Keep the latest layout of each text. */
function flow(props: RichProps, width: number) {
  const id = `${width} ${props.size} ${props.weight}`
  const old = layouts.get(props.runs)
  if (old?.id === id) return old.box
  const box = shape(props, width)
  layouts.set(props.runs, { id, box })
  return box
}
/** Lay out the joined text once, measuring every substring with the widest style in use. */
function shape({ runs, size: sizeTier, weight }: RichProps, width: number) {
  const size = typographyTier(sizeTier).size
  const c = (ruler ??= document.createElement('canvas').getContext('2d')!)
  const fonts = [...new Set(runs.map((run) => fontOf(run, size, weight)))]
  return layoutText(runs.map((run) => run.text).join(''), {
    width,
    lineHeight: Math.round(size * LINE),
    measure: (text) =>
      Math.max(
        ...fonts.map((font) => {
          c.font = font
          return c.measureText(text).width
        }),
      ),
  })
}

const FormattedText = component<RichProps>(
  'layer',
  ({ node, props }) => {
    return (b) => {
      const { runs, size: sizeTier, weight, color, code } = props
      const size = typographyTier(sizeTier).size
      const { lines, lineHeight } = flow(props, node.config.width)
      const ctx = b.ctx
      ctx.save()
      ctx.scale(node.PR, node.PR)
      ctx.textBaseline = 'middle'
      ctx.fillStyle = color
      for (const line of lines) {
        const middle = line.y + lineHeight / 2
        let x = 0
        let offset = 0
        for (const run of runs) {
          const from = Math.max(line.start, offset)
          const to = Math.min(line.end, offset + run.text.length)
          const start = offset
          offset += run.text.length
          // A run outside this line gives an empty or reversed range.
          if (from >= to) continue
          const text = run.text.slice(from - start, to - start)
          ctx.font = fontOf(run, size, weight)
          const { width } = ctx.measureText(text)
          if (run.code) {
            ctx.fillStyle = code
            ctx.beginPath()
            ctx.roundRect(x, middle - size * 0.68, width, size * 1.36, 4)
            ctx.fill()
            ctx.fillStyle = color
          }
          drawRuns(ctx, [{ text }], x, middle)
          if (run.href) ctx.fillRect(x, middle + size * 0.58, width, 1)
          if (run.strike) ctx.fillRect(x, middle, width, 1)
          x += width
        }
      }
      ctx.restore()
    }
  },
  {
    measureContent: (props) => (width) => {
      const box = flow(props, width)
      return { width: Math.ceil(box.width), height: box.height }
    },
  },
)

export function RichText({
  runs,
  size = 'sm' as FontSize,
  weight = 400,
  role = 'text',
  ...style
}: Style & {
  runs: readonly Run[]
  size?: FontSize
  weight?: number
  role?: 'text' | 'heading'
}) {
  const c = palette.value
  const props = { runs, size: size as FontSize, weight, color: c.fg, code: c.code }
  return (
    <FormattedText
      {...props}
      semantics={{ role, name: runs.map((run) => run.text).join('') }}
      {...style}
    />
  )
}
