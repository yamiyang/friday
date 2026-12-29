import { useId, useRef, useState } from 'react'
import type { OptionsReplyHandler, OptionsSpec } from '../lib/options'

export function OptionsForm({ options, onOptionsReply }: { options: OptionsSpec; onOptionsReply: OptionsReplyHandler }) {
  const id = useId()
  const [selected, setSelected] = useState<number[]>([])
  const [other, setOther] = useState('')
  const [pending, setPending] = useState(false)
  const [replied, setReplied] = useState(false)
  const [failed, setFailed] = useState(false)
  // State alone cannot guard two clicks in the same synchronous React batch.
  const sending = useRef(false)
  const accepted = useRef(false)
  const otherIndex = options.choices.length
  const hasOther = selected.includes(otherIndex)
  const valid = selected.length > 0 && (!hasOther || other.trim().length > 0)

  function choose(index: number) {
    if (sending.current || accepted.current) return
    setSelected((previous) => options.multiple
      ? previous.includes(index) ? previous.filter((item) => item !== index) : [...previous, index]
      : [index])
  }

  async function submit() {
    if (sending.current || accepted.current || !valid) return
    sending.current = true
    setPending(true)
    setFailed(false)
    const answers = options.choices.filter((_, index) => selected.includes(index))
    if (hasOther) answers.push(`其他：${other.trim()}`)
    try {
      if (await onOptionsReply([options.question, ...answers].join('\n')) === true) {
        accepted.current = true
        setReplied(true)
      } else {
        setFailed(true)
      }
    } catch {
      // Never echo potentially sensitive transport exception details.
      setFailed(true)
    } finally {
      sending.current = false
      setPending(false)
    }
  }

  return (
    <form className="options-form" onSubmit={(event) => event.preventDefault()}>
      <fieldset disabled={pending || replied}>
        <legend>{options.question}</legend>
        <div className="options-choices">
          {options.choices.map((choice, index) => (
            <label className="options-choice" key={choice}>
              <input type={options.multiple ? 'checkbox' : 'radio'} name={id} disabled={pending || replied} checked={selected.includes(index)} onChange={() => choose(index)} />
              <span>{choice}</span>
            </label>
          ))}
          <label className="options-choice">
            <input type={options.multiple ? 'checkbox' : 'radio'} name={id} disabled={pending || replied} checked={hasOther} onChange={() => choose(otherIndex)} />
            <span>其他</span>
          </label>
        </div>
        {hasOther && <textarea aria-label="其他内容" maxLength={1000} value={other} onChange={(event) => setOther(event.target.value.slice(0, 1000))} placeholder="填写其他内容" rows={2} />}
        <div className="options-footer">
          <button type="button" disabled={!valid || pending || replied} onClick={() => void submit()}>{pending ? '提交中…' : '提交'}</button>
          {options.multiple && <span className="muted">可多选</span>}
        </div>
      </fieldset>
      {failed && <div className="options-error" role="alert">回复未发送，请重试。</div>}
      <span className="options-status" role="status">{replied ? '已回复' : pending ? '正在发送回复' : ''}</span>
    </form>
  )
}
