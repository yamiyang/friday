import { Column, component, Paint, Row, signal } from '@kinyo/ui'
import { Button, Txt } from '../components/ui'
import { palette } from '../theme'
import { cardHeight, cardWidth, treeLayout, type TreeMember } from './tree'
import { drag } from './drag'

export const TreeDiagram = component<{
  members: readonly (TreeMember & { label: string })[]
  width: number
  selected?: string
  onMove(id: string, parent: string | null): void
  onSelect(id: string): void
}>(() => {
  const scroll = signal(0)
  const hover = signal<string | undefined>(undefined)
  let move: (id: string, parent: string | null) => void
  let select: (id: string) => void
  const pointer = drag(
    (id, parent) => move(id, parent),
    (id) => select(id),
  )
  return ({ members, width, selected, onMove, onSelect }) => {
    const c = palette.value
    const layout = treeLayout(members, width)
    const max = layout.width - width
    const offset = Math.min(max, scroll.value)
    const left = (x: number) => x - offset
    const hit = (x: number, y: number) =>
      layout.nodes.find(
        (node) =>
          x >= left(node.x) &&
          x < left(node.x) + cardWidth &&
          y >= node.y &&
          y < node.y + cardHeight,
      )?.member.id
    move = onMove
    select = onSelect
    return (
      <Column className="gap-2">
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
          height={layout.height}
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
                const a = left(from.x) + cardWidth / 2
                const b = left(to.x) + cardWidth / 2
                const mid = (from.y + cardHeight + to.y) / 2
                ctx.moveTo(a, from.y + cardHeight)
                ctx.lineTo(a, mid)
                ctx.lineTo(b, mid)
                ctx.lineTo(b, to.y)
              }
              ctx.stroke()
            }}
          />
          {layout.nodes.map(({ member, x, y }) => (
            <Row
              key={member.id}
              className="absolute items-center justify-center overflow-hidden"
              width={cardWidth}
              height={cardHeight}
              left={left(x)}
              top={y}
              borderWidth={hover.value === member.id ? 2 : 1}
              borderColor={
                hover.value === member.id || selected === member.id ? c.primary : c.lineStrong
              }
              borderRadius={9}
              backgroundColor={c.surface}
              paddingLeft={6} paddingRight={6}
            >
              <Txt>{member.label}</Txt>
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
