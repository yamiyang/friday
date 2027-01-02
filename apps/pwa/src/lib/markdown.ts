import type { Definition, PhrasingContent, Root, RootContent } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { parseOptions, type OptionsSpec } from './options'

export interface Run {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
  strike?: boolean
  href?: string
}

export type Block =
  | { type: 'text'; runs: Run[]; heading?: number }
  | { type: 'code'; text: string; options?: OptionsSpec }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'list'; items: { marker: string; blocks: Block[] }[] }
  | { type: 'table'; rows: Run[][][] }
  | { type: 'rule' }

const parser = unified().use(remarkParse).use(remarkGfm)

/** CommonMark accepts an unfinished fence as code. Only a closed one may become a form. */
function closedFence(raw: string) {
  const lines = raw.split('\n')
  const fence = /^(`{3,}|~{3,})/.exec(lines[0]!.trimStart())?.[1]
  const closing = lines.at(-1)!.trim()
  return (
    !!fence &&
    lines.length > 2 &&
    closing.length >= fence.length &&
    [...closing].every((character) => character === fence[0])
  )
}

export function parseMarkdown(source: string): Block[] {
  const tree: Root = parser.parse(source)
  const definitions = new Map<string, Definition>()
  for (const node of tree.children)
    if (node.type === 'definition') definitions.set(node.identifier, node)

  function inline(nodes: PhrasingContent[], style: Omit<Run, 'text'> = {}): Run[] {
    return nodes.flatMap((node): Run[] => {
      switch (node.type) {
        case 'text':
        case 'html':
          return [{ ...style, text: node.value }]
        case 'inlineCode':
          return [{ ...style, text: node.value, code: true }]
        case 'break':
          return [{ ...style, text: '\n' }]
        case 'strong':
          return inline(node.children, { ...style, bold: true })
        case 'emphasis':
          return inline(node.children, { ...style, italic: true })
        case 'delete':
          return inline(node.children, { ...style, strike: true })
        case 'link':
          return inline(node.children, { ...style, href: node.url })
        case 'linkReference':
          return inline(node.children, { ...style, href: definitions.get(node.identifier)?.url })
        // Remote images stay links, so opening a chat cannot leak an IP address.
        case 'image':
          return [{ ...style, text: '🖼 ' + (node.alt || '图片'), href: node.url }]
        case 'imageReference':
          return [
            {
              ...style,
              text: '🖼 ' + (node.alt || '图片'),
              href: definitions.get(node.identifier)?.url,
            },
          ]
        case 'footnoteReference':
          return [{ ...style, text: `[${node.label}]` }]
      }
    })
  }

  function blocks(nodes: RootContent[]): Block[] {
    return nodes.flatMap((node): Block[] => {
      switch (node.type) {
        case 'paragraph':
          return [{ type: 'text', runs: inline(node.children) }]
        case 'heading':
          return [{ type: 'text', runs: inline(node.children), heading: node.depth }]
        case 'html':
          return [{ type: 'text', runs: [{ text: node.value }] }]
        case 'code': {
          const { start, end } = node.position!
          const form =
            node.lang === 'options' &&
            !node.meta &&
            closedFence(source.slice(start.offset, end.offset))
          return [
            {
              type: 'code',
              text: node.value,
              options: (form && parseOptions(node.value)) || undefined,
            },
          ]
        }
        case 'blockquote':
          return [{ type: 'quote', blocks: blocks(node.children) }]
        case 'list': {
          const first = node.start ?? 1
          return [
            {
              type: 'list',
              items: node.children.map((item, i) => ({
                marker:
                  typeof item.checked === 'boolean'
                    ? item.checked
                      ? '☑'
                      : '☐'
                    : node.ordered
                      ? first + i + '.'
                      : '•',
                blocks: blocks(item.children),
              })),
            },
          ]
        }
        case 'table':
          return [
            {
              type: 'table',
              rows: node.children.map((row) => row.children.map((cell) => inline(cell.children))),
            },
          ]
        case 'thematicBreak':
          return [{ type: 'rule' }]
        case 'footnoteDefinition':
          return [
            {
              type: 'list',
              items: [
                {
                  marker: `[${node.label}]`,
                  blocks: blocks(node.children),
                },
              ],
            },
          ]
        default:
          return []
      }
    })
  }
  return blocks(tree.children)
}

/** Match the protocols accepted by Kinyo's Link and leave everything else as plain text. */
export function safeLink(href: string): string | undefined {
  const url = URL.parse(href, location.href)
  return url && ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : undefined
}
