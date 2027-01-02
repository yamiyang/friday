import { Column, component } from '@kinyo/ui'
import { Markdown as KinyoMarkdown } from '@kinyo/ui/markdown'
import { parseMarkdown, safeLink } from '../lib/markdown'
import type { Memory } from '../lib/memory'
import type { OptionsReplyHandler } from '../lib/options'
import { themeOf } from '../theme'
import { OptionsForm } from './OptionsForm'

/** Kinyo Markdown for generic blocks; fenced options forms stay interactive components. */
export const Markdown = component<{
  text: string
  onOptionsReply?: OptionsReplyHandler
  memory?: Memory
}>(() => {
  return ({ text, onOptionsReply, memory }) => {
    const parsed = parseMarkdown(text)
    const forms = onOptionsReply
      ? parsed.flatMap((block) =>
          block.type === 'code' && block.options ? [{ text: block.text, options: block.options }] : [],
        )
      : []
    const rest = forms.length
      ? text.replace(/^ {0,3}```options[^\n]*\n[\s\S]*?^ {0,3}```[ \t]*$/gm, '')
      : text
    return (
      <Column className="gap-2">
        {rest.trim() && (
          <KinyoMarkdown
            text={rest}
            size="sm"
            headings="same"
            theme={themeOf('field')}
            onLink={(href) => {
              const safe = safeLink(href)
              if (safe) window.open(safe, '_blank', 'noopener,noreferrer')
            }}
          />
        )}
        {forms.map((form) => (
          <OptionsForm
            key={form.text}
            options={form.options}
            onOptionsReply={onOptionsReply!}
            memory={memory}
          />
        ))}
      </Column>
    )
  }
})
