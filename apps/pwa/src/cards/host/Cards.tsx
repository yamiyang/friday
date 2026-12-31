import { renderCard, type Card, type CardView, type Slot, type Tone } from '@friday/schema'
import { Column, mot, Paint, Row, ScrollView, View, type Node } from 'motmot'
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
      width={92}
      height={92}
      flexShrink={0}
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

/** Motmot lays out one line per row, so split the grid into lines. */
function lines(columns: number, cells: CardView[]) {
  const starts = cells.flatMap((_, i) => (i % columns ? [] : [i]))
  return starts.map((start) => (
    <Row key={start} gap={6}>
      {Array.from({ length: columns }, (_, i) => {
        const cell = cells[start + i]
        return (
          <Column key={i} flex={1}>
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
        <View key={key} backgroundColor={c.code} borderRadius={5} paddingLeft={6} paddingRight={6}>
          <Txt fontSize={11} lineHeight={18} color={colorOf(node.tone)}>
            {node.text}
          </Txt>
        </View>
      )
    case 'progress':
      return (
        <Column key={key} gap={3} minWidth={48}>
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
        <Column key={key} gap={5} padding={9} borderRadius={8} backgroundColor={c.bg}>
          <Row justifyContent="space-between">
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
        <View key={key} flexShrink={0}>
          <Gauge label={node.label} text={node.text} value={node.value} />
        </View>
      )
    case 'mark':
      return (
        <View
          key={key}
          flex={1}
          height={18}
          borderRadius={2}
          backgroundColor={colorOf(node.tone)}
          semantics={{ role: 'img', name: node.label }}
        />
      )
    case 'row':
      return (
        <Row key={key} gap={node.children[0]!.type === 'mark' ? 3 : 6} alignItems="center">
          {node.children.map((child, i) =>
            // A column beside something else takes the space that is left.
            child.type === 'column' ? (
              <Column key={i} flex={1} paddingLeft={10}>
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
        <Column key={key} gap={4}>
          {node.children.map(draw)}
        </Column>
      )
    case 'grid':
      return (
        <Column key={key} gap={6}>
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
          <Column gap={10}>{node.children.map(draw)}</Column>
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
export const Page = mot<{ boards: BoardPair; name: string }>(() => ({ boards, name }) => {
  const cards = cardsIn(boards, 'panel').filter((card) => pageOf(card) === name)
  const views = viewsOf(boards, cards)
  return (
    <Column gap={12}>
      {views.map((view, i) =>
        view.type === 'column' ? (
          // The parts of a page need more room than the lines of a small card.
          <Column key={i} gap={10}>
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
export const Cards = mot<{ boards?: BoardPair; slot: 'name.right' | 'composer.top' }>(
  () =>
    ({ boards, slot }) => {
      const views = boards ? viewsOf(boards, cardsIn(boards, slot)) : []
      if (!views.length) return null
      if (slot === 'name.right')
        return (
          <Row key={slot} height={20} maxWidth={180} gap={4} alignItems="center" flexShrink={0}>
            {views.map(draw)}
          </Row>
        )
      return (
        <Column key={slot} flexShrink={0} backgroundColor={palette.value.bg}>
          <ScrollView
            maxHeight={132}
            padding={10}
            paddingLeft={20}
            paddingRight={20}
            gap={8}
            semantics={{ name: '卡片' }}
          >
            {views.map(draw)}
          </ScrollView>
        </Column>
      )
    },
)
