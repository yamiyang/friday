import ReactMarkdown, { type Components } from 'react-markdown'
import { createContext, useContext } from 'react'
import remarkGfm from 'remark-gfm'
import { parseOptions, type OptionsReplyHandler } from '../lib/options'
import { OptionsForm } from './OptionsForm'

/**
 * Messages come from other people: raw HTML is never rendered (react-markdown default), links
 * open in a new tab without referrer, and remote images are shown as links so opening a chat
 * cannot leak your IP to a tracking pixel.
 */
const components: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  ),
  img: ({ src, alt }) => (
    <a className="img-link" href={String(src)} target="_blank" rel="noopener noreferrer nofollow">
      🖼 {alt || '图片'}
    </a>
  ),
}

type MarkdownNode = {
  type: string
  value?: string
  lang?: string | null
  meta?: string | null
  position?: { start: { offset?: number }; end: { offset?: number } }
  data?: { hProperties?: Record<string, unknown> }
  children?: MarkdownNode[]
}

/** Annotate actual code AST nodes, not regex matches in prose/inline code. */
function remarkOptions() {
  return (tree: MarkdownNode, file: { value: unknown }) => {
    const source = String(file.value)
    const visit = (node: MarkdownNode) => {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (node.type === 'code' && node.lang === 'options' && !node.meta && node.value
        && start !== undefined && end !== undefined) {
        const raw = source.slice(start, end)
        const lines = raw.split('\n')
        const opening = lines[0]!.trimStart()
        const marker = opening[0]
        let width = 0
        while (opening[width] === marker) width++
        const closing = lines[lines.length - 1]!.trim()
        // CommonMark accepts unfinished fences as code too; those must not activate.
        if ((marker === '`' || marker === '~') && width >= 3 && lines.length > 2
          && closing.length >= width && [...closing].every((character) => character === marker)) {
          node.data = { ...node.data, hProperties: { ...node.data?.hProperties, optionsSource: node.value } }
        }
      }
      node.children?.forEach(visit)
    }
    visit(tree)
  }
}

/** Transform only prose text nodes; never rewrite the Markdown source or code/HTML nodes. */
function remarkSoftBreaks() {
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (!node.children || node.type === 'code' || node.type === 'inlineCode') return
      node.children = node.children.flatMap((child) => {
        if (child.type === 'text' && child.value?.includes('\n')) {
          return child.value.split('\n').flatMap((value, index) =>
            index === 0 ? [{ type: 'text', value }] : [{ type: 'break' }, { type: 'text', value }],
          )
        }
        visit(child)
        return [child]
      })
    }
    visit(tree)
  }
}

const OptionsReplyContext = createContext<OptionsReplyHandler | undefined>(undefined)

// Component identities stay stable when message lists rerender or callbacks change.
const renderComponents: Components = {
  ...components,
  pre: function OptionsPre({ node, children, ...props }) {
    const onOptionsReply = useContext(OptionsReplyContext)
    const code = node?.children[0]
    const source = code?.type === 'element' && code.tagName === 'code' && code.properties.optionsSource
    const options = onOptionsReply && typeof source === 'string' ? parseOptions(source) : null
    return options && onOptionsReply
      ? <OptionsForm key={source as string} options={options} onOptionsReply={onOptionsReply} />
      : <pre {...props}>{children}</pre>
  },
  // The internal AST annotation is never forwarded as a DOM attribute.
  code: ({ node: _node, children, className }) => <code className={className}>{children}</code>,
}

export function Markdown({ text, onOptionsReply }: { text: string; onOptionsReply?: OptionsReplyHandler }) {
  return (
    <div className="md">
      <OptionsReplyContext.Provider value={onOptionsReply}>
        <ReactMarkdown remarkPlugins={[remarkGfm, remarkSoftBreaks, remarkOptions]} components={renderComponents}>
          {text}
        </ReactMarkdown>
      </OptionsReplyContext.Provider>
    </div>
  )
}
