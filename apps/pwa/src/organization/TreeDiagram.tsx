import { Column, component, Paint, Row, signal, type Child } from '@kinyo/ui'
import { Button, Line } from '../components/ui'
import { palette } from '../theme'
import { cardHeight, cardWidth, treeLayout, type TreeMember } from './tree'
import { drag } from './drag'

export const TreeDiagram = component<{
  members: readonly (TreeMember & { label: string })[]
  width: number
  maxHeight?: number
  renderMarker?(id: string, size: number): Child
  selected?: string
  onMove(id: string, parent: string | null): void
  onSelect(id: string): void
}>(() => {
  const original = signal(false)
  const scroll = signal(0)
  const hover = signal<string | undefined>(undefined)
  let move: (id: string, parent: string | null) => void
  let select: (id: string) => void
  const pointer = drag(
    (id, parent) => move(id, parent),
    (id) => select(id),
  )
  return ({ members, width, maxHeight = 500, renderMarker, selected, onMove, onSelect }) => {
    const c = palette.value
    const layout = treeLayout(members, width)
    const fit = Math.min(1, width / layout.width, maxHeight / layout.height)
    const scale = original.value ? 1 : fit
    const horizontal = (width - layout.width * scale) / 2
    const max = Math.max(0, -horizontal * 2)
    const x0 = Math.max(0, horizontal)
    const w = cardWidth * scale
    const h = cardHeight * scale
    const offset = Math.min(max, scroll.value)
    const left = (x: number) => x0 + x * scale - offset
    const top = (y: number) => y * scale
    const hit = (x: number, y: number) =>
      layout.nodes.find(
        (node) =>
          x >= left(node.x) && x < left(node.x) + w && y >= top(node.y) && y < top(node.y) + h,
      )?.member.id
    move = onMove
    select = onSelect
    return (
      <Column className="gap-2">
        {fit < 1 && (
          <Row className="gap-2">
            <Button
              disabled={!original.value}
              onClick={() => {
                original.value = false
                scroll.value = 0
              }}
            >
              适配全图
            </Button>
            <Button
              disabled={original.value}
              onClick={() => {
                original.value = true
              }}
            >
              原始大小
            </Button>
          </Row>
        )}
        {max > 0 && (
          <Row className="gap-2">
            <Button
              disabled={offset === 0}
              onClick={() => {
                scroll.value = Math.max(0, offset - width / 2)
              }}
            >
              向左查看
            </Button>
            <Button
              disabled={offset === max}
              onClick={() => {
                scroll.value = Math.min(max, offset + width / 2)
              }}
            >
              向右查看
            </Button>
          </Row>
        )}
        <Column
          className="relative overflow-hidden"
          width={width}
          height={layout.height * scale}
          backgroundColor={c.bg}
          borderRadius={8}
        >
          <Paint
            className="absolute inset-0"
            render={({ ctx }) => {
              ctx.strokeStyle = c.lineStrong
              ctx.lineWidth = 1.5
              ctx.beginPath()
              for (const { from, to } of layout.edges) {
                const a = left(from.x) + w / 2
                const b = left(to.x) + w / 2
                const mid = (top(from.y) + h + top(to.y)) / 2
                ctx.moveTo(a, top(from.y) + h)
                ctx.lineTo(a, mid)
                ctx.lineTo(b, mid)
                ctx.lineTo(b, top(to.y))
              }
              ctx.stroke()
            }}
          />
          {layout.nodes.map(({ member, x, y }) => (
            <Row
              key={member.id}
              className="absolute items-center overflow-hidden"
              width={w}
              height={h}
              left={left(x)}
              top={top(y)}
              borderWidth={hover.value === member.id ? 2 : 1}
              borderColor={
                hover.value === member.id || selected === member.id ? c.primary : c.lineStrong
              }
              borderRadius={9}
              backgroundColor={c.surface}
              paddingLeft={7 * scale}
              paddingRight={7 * scale}
              gap={6 * scale}
            >
              {renderMarker?.(member.id, 24 * scale)}
              <Line size={14 * scale} flex={1}>
                {member.label}
              </Line>
            </Row>
          ))}
          <Paint
            className="absolute inset-0"
            render={() => {}}
            onPointerDown={({ x, y }) => pointer.down(hit(x, y))}
            onPointerMove={({ x, y }) => {
              hover.value = hit(x, y)
            }}
            onPointerUp={({ x, y }) => pointer.up(hit(x, y))}
            onPointerCancel={pointer.cancel}
          />
        </Column>
      </Column>
    )
  }
})
