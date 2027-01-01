import { renderCard, type Card, type CardView, type Slot, type Tone } from '@friday/schema'
import { Column, component, Paint, Row, ScrollView, View, type Node } from '@kinyo/ui'
import type { BoardPair } from '../../direct'
import { palette, SANS } from '../../theme'
import { Markdown } from '../../components/Markdown'
import { Card as Box, Disclosure, Track, Txt } from '../../components/ui'

function colorOf(tone?: Tone) {
  const c = palette.value
  switch (tone) {
    case 'neutral':
      return c.muted
    case 'success':
      return c.ok
    case 'warning':
      return c.warn
    case 'danger':
      return c.err
    default:
      return c.fg
  }
}

function Gauge({ label, text, value }: { label: string; text: string; value: number }) {
  const c = palette.value
  return (
    <Paint
      className="w-23 h-23 shrink-0"
      semantics={{ role: 'img', name: `${label} ${text}` }}
      render={({ ctx, width, height }) => {
        const ring = (color: string, share: number) => {
          ctx.beginPath()
          ctx.arc(width / 2, height / 2, width / 2 - 5, -Math.PI / 2, (share * 2 - 0.5) * Math.PI)
          ctx.strokeStyle = color
          ctx.stroke()
        }
        ctx.lineWidth = 7
        ring(c.line, 1)
        ring(c.ok, value)
        ctx.textAlign = 'center'
        ctx.fillStyle = c.fg
        ctx.font = '600 24px ' + SANS
        ctx.fillText(text, width / 2, height / 2 + 5, width - 24)
        ctx.fillStyle = c.muted
        ctx.font = '11px ' + SANS
        ctx.fillText(label, width / 2, height / 2 + 21, width - 24)
      }}
    />
  )
}

/** Kinyo lays out one line per row, so split the grid into lines. */
function lines(columns: number, cells: CardView[]) {
  const starts = cells.flatMap((_, i) => (i % columns ? [] : [i]))
  return starts.map((start) => (
    <Row key={start} className="gap-1.5">
      {Array.from({ length: columns }, (_, i) => {
        const cell = cells[start + i]
        return (
          <Column key={i} className="flex-1">
            {cell && draw(cell, 0)}
          </Column>
        )
      })}
    </Row>
  ))
}

function draw(node: CardView, key: number): Node {
  const c = palette.value
  switch (node.type) {
    case 'badge':
      return (
        <View key={key} backgroundColor={c.code} className="rounded-[5px] px-1.5">
          <Txt fontSize={11} lineHeight={18} color={colorOf(node.tone)}>
            {node.text}
          </Txt>
        </View>
      )
    case 'progress':
      return (
        <Column key={key} className="gap-[3px] min-w-12">
          {node.label && (
            <Txt muted fontSize={12}>
              {node.label}
            </Txt>
          )}
          <Track value={node.value} />
        </Column>
      )
    case 'metric':
      return (
        <Column key={key} className="p-[9px] gap-[5px] rounded-lg" backgroundColor={c.bg}>
          <Row className="justify-between">
            <Txt muted fontSize={12}>
              {node.label}
            </Txt>
            <Txt fontSize={12} fontWeight={600}>
              {node.text}
            </Txt>
          </Row>
          {node.value !== undefined && <Track value={node.value} height={4} />}
        </Column>
      )
    case 'gauge':
      return (
        <View key={key} className="shrink-0">
          <Gauge label={node.label} text={node.text} value={node.value} />
        </View>
      )
    case 'mark':
      return (
        <View
          key={key}
          className="flex-1 h-[18px] rounded-[2px]"
          backgroundColor={colorOf(node.tone)}
          semantics={{ role: 'img', name: node.label }}
        />
      )
    case 'row':
      return (
        <Row key={key} gap={node.children[0]!.type === 'mark' ? 3 : 6} className="items-center">
          {node.children.map((child, i) =>
            // A column beside something else takes the space that is left.
            child.type === 'column' ? (
              <Column key={i} className="flex-1 pl-2.5">
                {draw(child, 0)}
              </Column>
            ) : (
              draw(child, i)
            ),
          )}
        </Row>
      )
    case 'column':
      return (
        <Column key={key} className="gap-1">
          {node.children.map(draw)}
        </Column>
      )
    case 'grid':
      return (
        <Column key={key} className="gap-1.5">
          {lines(node.columns, node.children)}
        </Column>
      )
    case 'box':
      return (
        <View key={key}>
          <Box fill={c.bg}>{node.children.map(draw)}</Box>
        </View>
      )
    case 'fold':
      return (
        <Disclosure key={key} title={node.title}>
          <Column className="gap-2.5">{node.children.map(draw)}</Column>
        </Disclosure>
      )
    case 'markdown':
      return <Markdown key={key} text={node.text} />
    case 'text':
      return (
        <Txt
          key={key}
          selectable
          fontSize={node.tone === 'neutral' ? 12 : 13}
          fontWeight={node.strong ? 600 : 400}
          color={colorOf(node.tone)}
        >
          {node.text}
        </Txt>
      )
  }
}

const cardsIn = (boards: BoardPair | undefined, slot: Slot): Card[] =>
  boards
    ? [...boards.public.cards, ...boards.session.cards].filter((card) => card.slot === slot)
    : []
function viewsOf(boards: BoardPair, cards: Card[]) {
  const data = { public: boards.public.data, session: boards.session.data }
  return cards.flatMap((card) => renderCard(card, data) ?? [])
}

const pageOf = (card: Card) => card.name ?? '主页'
/** Names of the pages that somebody's cards declare for the panel. */
export const pagesOf = (boards?: BoardPair) => [...new Set(cardsIn(boards, 'panel').map(pageOf))]

/** One page of the panel. */
export const Page = component<{ boards: BoardPair; name: string }>(() => ({ boards, name }) => {
  const cards = cardsIn(boards, 'panel').filter((card) => pageOf(card) === name)
  const views = viewsOf(boards, cards)
  return (
    <Column className="gap-3">
      {views.map((view, i) =>
        view.type === 'column' ? (
          // The parts of a page need more room than the lines of a small card.
          <Column key={i} className="gap-2.5">
            {view.children.map(draw)}
          </Column>
        ) : (
          draw(view, i)
        ),
      )}
      {!views.length && <Txt muted>暂无内容</Txt>}
    </Column>
  )
})

/** Cards of one person or agent. The slot, not the card, decides how much room there is. */
export const Cards = component<{ boards?: BoardPair; slot: 'name.right' | 'composer.top' }>(
  () =>
    ({ boards, slot }) => {
      const views = boards ? viewsOf(boards, cardsIn(boards, slot)) : []
      if (!views.length) return null
      if (slot === 'name.right')
        return (
          <Row key={slot} className="h-5 max-w-45 gap-1 items-center shrink-0">
            {views.map(draw)}
          </Row>
        )
      return (
        <Column key={slot} className="shrink-0" backgroundColor={palette.value.bg}>
          <ScrollView className="p-2.5 max-h-33 px-5 gap-2" semantics={{ name: '卡片' }}>
            {views.map(draw)}
          </ScrollView>
        </Column>
      )
    },
)
