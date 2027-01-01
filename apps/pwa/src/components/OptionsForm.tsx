import { Column, component, Row, signal, Textarea } from '@kinyo/ui'
import { recall, type Memory } from '../lib/memory'
import type { OptionsReplyHandler, OptionsSpec } from '../lib/options'
import { palette, themeOf } from '../theme'
import { Alert, Button, Choice, Txt } from './ui'

const blank = () => ({
  selected: signal<readonly number[]>([]),
  other: signal(''),
  status: signal<'idle' | 'pending' | 'failed' | 'replied'>('idle'),
})

export const OptionsForm = component<{
  options: OptionsSpec
  onOptionsReply: OptionsReplyHandler
  memory?: Memory
}>(() => {
  const own: Memory = new Map()
  return ({ options, onOptionsReply, memory }) => {
    const { selected, other, status } = recall(memory ?? own, 'form:' + options.question, blank)
    const otherIndex = options.choices.length
    const hasOther = selected.value.includes(otherIndex)
    const locked = status.value === 'pending' || status.value === 'replied'
    const valid = selected.value.length > 0 && (!hasOther || !!other.value.trim())

    function choose(index: number) {
      selected.update((old) => {
        if (!options.multiple) return [index]
        return old.includes(index) ? old.filter((item) => item !== index) : [...old, index]
      })
    }
    async function submit() {
      status.value = 'pending'
      const answers = options.choices.filter((_, index) => selected.value.includes(index))
      if (hasOther) answers.push(`其他：${other.value.trim()}`)
      try {
        const sent = await onOptionsReply([options.question, ...answers].join('\n'))
        status.value = sent ? 'replied' : 'failed'
      } catch {
        // Never echo potentially sensitive transport exception details.
        status.value = 'failed'
      }
    }
    return (
      <Column className="gap-2">
        <Txt fontWeight={600}>{options.question}</Txt>
        <Column className="gap-0.5">
          {[...options.choices, '其他'].map((choice, index) => (
            <Choice
              key={index}
              label={choice}
              round={!options.multiple}
              disabled={locked}
              value={selected.value.includes(index)}
              onChange={() => choose(index)}
            />
          ))}
        </Column>
        {hasOther && (
          <Textarea
            key="other"
            label="其他内容"
            placeholder="填写其他内容"
            maxLength={1000}
            height={64}
            theme={themeOf('field')}
            disabled={locked}
            value={other.value}
            onChange={(value) => {
              other.value = value.slice(0, 1000)
            }}
          />
        )}
        <Row key="submit" className="gap-2.5 items-center">
          <Button small tone="primary" disabled={!valid || locked} onClick={() => void submit()}>
            {status.value === 'pending' ? '提交中…' : '提交'}
          </Button>
          {options.multiple && (
            <Txt muted fontSize={12}>
              可多选
            </Txt>
          )}
        </Row>
        {status.value === 'failed' && <Alert text="回复未发送，请重试。" />}
        {status.value === 'replied' && <Alert text="已回复" color={palette.value.ok} />}
      </Column>
    )
  }
})
