import { renderCard, type Slot, type Tone, type CardView } from '@friday/schema'
import { Column, mot, Row, ScrollView, View, type Node } from 'motmot'
import type { BoardPair } from '../direct'
import { palette } from '../theme'
import { Markdown } from './Markdown'
import { Track, Txt } from './ui'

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
    case 'row':
      return (
        <Row key={key} gap={6} alignItems="center">
          {node.children.map(draw)}
        </Row>
      )
    case 'column':
      return (
        <Column key={key} gap={4}>
          {node.children.map(draw)}
        </Column>
      )
    case 'markdown':
      return <Markdown key={key} text={node.text} />
    case 'text':
      return (
        <Txt key={key} fontSize={13} color={colorOf(node.tone)}>
          {node.text}
        </Txt>
      )
  }
}

/** Cards of one person or agent. The slot, not the card, decides how much room there is. */
export const Cards = mot<{ boards?: BoardPair; slot: Slot }>(() => ({ boards, slot }) => {
  if (!boards) return null
  const data = { public: boards.public.data, session: boards.session.data }
  const views = [...boards.public.cards, ...boards.session.cards].flatMap((card) => {
    const view = card.slot === slot && renderCard(card, data)
    return view ? [view] : []
  })
  if (!views.length) return null
  if (slot === 'name.right')
    return (
      <Row key={slot} height={18} maxWidth={180} gap={4} flexShrink={0}>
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
})
