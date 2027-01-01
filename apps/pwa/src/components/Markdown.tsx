import { Column, Control, mot, Row, View, type Node } from 'motmot'
import { Link } from 'motmot-ui'
import { parseMarkdown, safeLink, type Block } from '../lib/markdown'
import type { Memory } from '../lib/memory'
import type { OptionsReplyHandler } from '../lib/options'
import { palette, themeOf } from '../theme'
import { OptionsForm } from './OptionsForm'
import { RichText, type Run } from './RichText'
import { Rule, Txt } from './ui'

const textOf = (runs: readonly Run[]) => runs.map((run) => run.text).join('')

/** Links are painted inline. Each one also gets a Motmot Link with a visible destination. */
function links(runs: readonly Run[]) {
  const found = new Map<string, string>()
  for (const run of runs) {
    const href = run.href && safeLink(run.href)
    if (href) found.set(href, (found.get(href) ?? '') + run.text)
  }
  return [...found].map(([href, label]) => {
    const host = new URL(href).host
    const text = !host || label.includes(host) ? label : `${label} · ${host}`
    return (
      <Control
        key={href}
        component={Link}
        props={{ href, text: '↗ ' + text, theme: themeOf('field') }}
        height={26}
      />
    )
  })
}

function Paragraph({ runs, heading }: { runs: Run[]; heading?: number }) {
  const plain = runs.every((run) =>
    Object.keys(run).every((key) => key === 'text' || !run[key as keyof Run]),
  )
  const size = heading === 1 ? 16 : heading === 2 ? 15 : 14
  const weight = heading ? 600 : 400
  const role = heading ? 'heading' : 'text'
  const targets = links(runs)
  // A paragraph that is only a link needs no second copy of its label.
  const linkOnly = targets.length === 1 && runs.every((run) => run.href)
  return (
    <Column className="gap-0.5">
      {!linkOnly &&
        (plain ? (
          <Txt selectable fontSize={size} fontWeight={weight} semantics={{ role }}>
            {textOf(runs)}
          </Txt>
        ) : (
          <RichText runs={runs} size={size} weight={weight} role={role} />
        ))}
      {targets}
    </Column>
  )
}

export const Markdown = mot<{
  text: string
  onOptionsReply?: OptionsReplyHandler
  memory?: Memory
}>(() => {
  let source: string | undefined
  let parsed: Block[] = []
  return ({ text, onOptionsReply, memory }) => {
    if (text !== source) {
      parsed = parseMarkdown(text)
      source = text
    }
    const c = palette.value
    function render(block: Block, i: number): Node {
      switch (block.type) {
        case 'text':
          return <Paragraph key={i} {...block} />
        case 'code':
          return block.options && onOptionsReply ? (
            <OptionsForm
              key={block.text}
              options={block.options}
              onOptionsReply={onOptionsReply}
              memory={memory}
            />
          ) : (
            <View key={i} backgroundColor={c.code} className="p-2.5 rounded-lg">
              <Txt selectable mono fontSize={12.5} semantics={{ role: 'code' }}>
                {block.text}
              </Txt>
            </View>
          )
        case 'quote':
          return (
            <Row key={i} className="gap-2.5">
              <View className="w-0.5 shrink-0" backgroundColor={c.lineStrong} />
              <Column className="flex-1 gap-2">{block.blocks.map(render)}</Column>
            </Row>
          )
        case 'list':
          return (
            <Column key={i} className="gap-1">
              {block.items.map((item, j) => (
                <Row key={j} className="gap-[7px] pl-1">
                  <Txt flexShrink={0}>{item.marker}</Txt>
                  <Column className="flex-1 gap-1">{item.blocks.map(render)}</Column>
                </Row>
              ))}
            </Column>
          )
        case 'table':
          return (
            <Column key={i} className="p-[1px] gap-[1px]" backgroundColor={c.lineStrong}>
              {block.rows.map((row, j) => (
                <Row key={j} className="gap-[1px]">
                  {row.map((runs, k) => (
                    <View
                      key={k}
                      className="p-1.5 flex-1"
                      backgroundColor={j ? c.surface : c.hover}
                    >
                      <Paragraph runs={j ? runs : runs.map((run) => ({ ...run, bold: true }))} />
                    </View>
                  ))}
                </Row>
              ))}
            </Column>
          )
        case 'rule':
          return <Rule key={i} />
      }
    }
    return <Column className="gap-2">{parsed.map(render)}</Column>
  }
})
