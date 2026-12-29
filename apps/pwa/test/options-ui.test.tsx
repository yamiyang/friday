// @vitest-environment jsdom
import type { ChatMessage } from '@friday/core'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Markdown } from '../src/components/Markdown'
import { MessageItem } from '../src/components/MessageItem'

const OptionsMarkdown = Markdown
const OptionsMessage = MessageItem
const config = { question: '选择方案', choices: ['方案一', '方案二'] }
const fence = (value: unknown = config, info = 'options') => `\`\`\`${info}\n${JSON.stringify(value)}\n\`\`\``
afterEach(cleanup)

function submit() { fireEvent.click(screen.getByRole('button', { name: '提交' })) }

describe('options Markdown AST rendering', () => {
  it('renders a form only for options code nodes and preserves surrounding Markdown', () => {
    const onOptionsReply = vi.fn(async () => true)
    const { container } = render(<OptionsMarkdown text={`前文 **强调**\n\n${fence()}\n\n后文`} onOptionsReply={onOptionsReply} />)
    expect(screen.getByRole('group', { name: '选择方案' })).toBeTruthy()
    expect(screen.getAllByRole('radio')).toHaveLength(3)
    expect(container.querySelector('pre')).toBeNull()
    expect(container.querySelector('strong')?.textContent).toBe('强调')
    expect(screen.getByText('后文')).toBeTruthy()
    expect(onOptionsReply).not.toHaveBeenCalled()
  })

  it.each(['Options', 'OPTIONS', 'options extra', 'options {action}', 'json', 'options-extra'])('keeps non-exact %s fences as code', (info) => {
    const { container } = render(<OptionsMarkdown text={fence(config, info)} onOptionsReply={vi.fn()} />)
    expect(container.querySelector('pre code')?.textContent).toBe(`${JSON.stringify(config)}\n`)
    expect(screen.queryByRole('group')).toBeNull()
  })

  it.each([
    '{bad json}',
    JSON.stringify({ ...config, command: 'rm -rf /' }),
    JSON.stringify({ ...config, action: 'deploy' }),
    JSON.stringify({ ...config, question: 'q'.repeat(301) }),
    JSON.stringify({ ...config, choices: ['a'.repeat(201), 'b'] }),
    JSON.stringify({ ...config, choices: ['x', 'x'] }),
    JSON.stringify({ ...config, multiple: 'false' }),
    JSON.stringify({ ...config, choices: ['only'] }),
    JSON.stringify({ ...config, choices: Array.from({ length: 9 }, (_, i) => String(i)) }),
  ])('preserves all invalid code without interactive controls: %s', (source) => {
    const { container } = render(<OptionsMarkdown text={`\`\`\`options\n${source}\n\`\`\``} onOptionsReply={vi.fn()} />)
    expect(container.querySelector('pre code')?.textContent).toBe(`${source}\n`)
    expect(screen.queryByRole('group')).toBeNull()
  })

  it('does not execute HTML, Markdown or URLs inside option text', () => {
    const hostile = { question: '<img src=x onerror=alert(1)> [link](https://tracker.test)', choices: ['<script>bad()</script>', 'https://tracker.test'] }
    const { container } = render(<OptionsMarkdown text={fence(hostile)} onOptionsReply={vi.fn()} />)
    expect(screen.getByText(hostile.question)).toBeTruthy()
    expect(screen.getByText(hostile.choices[0]!)).toBeTruthy()
    expect(container.querySelector('a, img, script')).toBeNull()
  })

  it('keeps valid options as code without a callback', () => {
    const { container } = render(<Markdown text={fence()} />)
    expect(container.querySelector('pre code')?.textContent).toBe(`${JSON.stringify(config)}\n`)
    expect(screen.queryByRole('group')).toBeNull()
  })

  it('does not activate inline code, escaped fences or unfinished fences', () => {
    const text = `\`${JSON.stringify(config)}\`\n\n\\\`\\\`\\\`options\n\n\`\`\`options\n${JSON.stringify(config)}`
    const { container } = render(<OptionsMarkdown text={text} onOptionsReply={vi.fn()} />)
    expect(screen.queryByRole('group')).toBeNull()
    expect(container.querySelectorAll('code')).toHaveLength(2)
  })

  it('isolates multiple AST code-node forms', async () => {
    const onOptionsReply = vi.fn(async () => true)
    render(<OptionsMarkdown text={`${fence()}\n\n${fence({ question: '另一个问题', choices: ['a', 'b'], multiple: true })}`} onOptionsReply={onOptionsReply} />)
    const first = screen.getByRole('group', { name: '选择方案' })
    const second = screen.getByRole('group', { name: '另一个问题' })
    fireEvent.click(within(first).getByRole('radio', { name: '方案一' }))
    expect((within(second).getByRole('button', { name: '提交' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(first).getByRole('button', { name: '提交' }))
    await screen.findByText('已回复')
    expect(onOptionsReply).toHaveBeenCalledExactlyOnceWith('选择方案\n方案一')
  })
})

describe('explicit options reply submission', () => {
  it('retains selection, pending guard and acceptance through parent rerenders with new callbacks', async () => {
    let resolve!: (value: boolean) => void
    const onOptionsReply = vi.fn((_text: string) => new Promise<boolean>((res) => { resolve = res }))
    const { rerender } = render(<OptionsMarkdown text={fence()} onOptionsReply={(text) => onOptionsReply(text)} />)
    fireEvent.click(screen.getByRole('radio', { name: '方案一' }))
    rerender(<OptionsMarkdown text={fence()} onOptionsReply={(text) => onOptionsReply(text)} />)
    expect((screen.getByRole('radio', { name: '方案一' }) as HTMLInputElement).checked).toBe(true)
    submit()
    rerender(<OptionsMarkdown text={fence()} onOptionsReply={(text) => onOptionsReply(text)} />)
    expect((screen.getByRole('radio', { name: '方案一' }) as HTMLInputElement).disabled).toBe(true)
    await act(async () => resolve(true))
    rerender(<OptionsMarkdown text={fence()} onOptionsReply={(text) => onOptionsReply(text)} />)
    expect(screen.getByText('已回复')).toBeTruthy()
    submit()
    expect(onOptionsReply).toHaveBeenCalledTimes(1)
  })

  it('requires an explicit submit click, sends question and single selected option and marks success', async () => {
    const onOptionsReply = vi.fn(async () => true)
    render(<OptionsMarkdown text={fence()} onOptionsReply={onOptionsReply} />)
    expect((screen.getByRole('button', { name: '提交' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: '方案一' }))
    fireEvent.click(screen.getByRole('radio', { name: '方案二' }))
    expect(onOptionsReply).not.toHaveBeenCalled()
    expect((screen.getByRole('radio', { name: '方案一' }) as HTMLInputElement).checked).toBe(false)
    submit()
    await screen.findByText('已回复')
    expect(onOptionsReply).toHaveBeenCalledExactlyOnceWith('选择方案\n方案二')
    fireEvent.submit(screen.getByRole('group').closest('form')!)
    expect(onOptionsReply).toHaveBeenCalledTimes(1)
  })

  it('supports multi-select and bounded custom text, without auto submitting on Enter', async () => {
    const onOptionsReply = vi.fn(async () => true)
    render(<OptionsMarkdown text={fence({ ...config, multiple: true })} onOptionsReply={onOptionsReply} />)
    expect(screen.getAllByRole('checkbox')).toHaveLength(3)
    fireEvent.click(screen.getByRole('checkbox', { name: '方案二' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '方案一' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '其他' }))
    const other = screen.getByRole('textbox', { name: '其他内容' }) as HTMLTextAreaElement
    expect(other.maxLength).toBe(1000)
    fireEvent.change(other, { target: { value: '  自定义\n回答  ' } })
    fireEvent.keyDown(other, { key: 'Enter' })
    fireEvent.submit(screen.getByRole('group').closest('form')!)
    expect(onOptionsReply).not.toHaveBeenCalled()
    submit()
    await screen.findByText('已回复')
    expect(onOptionsReply).toHaveBeenCalledExactlyOnceWith('选择方案\n方案一\n方案二\n其他：自定义\n回答')
  })

  it('rejects blank custom text and bounds programmatically supplied text', async () => {
    const onOptionsReply = vi.fn(async () => true)
    render(<OptionsMarkdown text={fence()} onOptionsReply={onOptionsReply} />)
    fireEvent.click(screen.getByRole('radio', { name: '其他' }))
    const other = screen.getByRole('textbox', { name: '其他内容' })
    fireEvent.change(other, { target: { value: '   ' } })
    expect((screen.getByRole('button', { name: '提交' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(other, { target: { value: 'a'.repeat(1001) } })
    submit()
    await screen.findByText('已回复')
    expect(onOptionsReply).toHaveBeenCalledExactlyOnceWith(`选择方案\n其他：${'a'.repeat(1000)}`)
  })

  it.each([false, 'reject'])('keeps selection after %s failure, releases pending and permits retry', async (outcome) => {
    let resolve!: (value: boolean) => void
    let reject!: (reason: Error) => void
    const onOptionsReply = vi.fn(() => new Promise<boolean>((res, rej) => { resolve = res; reject = rej }))
    render(<OptionsMarkdown text={fence()} onOptionsReply={onOptionsReply} />)
    fireEvent.click(screen.getByRole('radio', { name: '方案一' }))
    const button = screen.getByRole('button', { name: '提交' })
    act(() => { button.click(); button.click() })
    expect(onOptionsReply).toHaveBeenCalledTimes(1)
    expect((screen.getByRole('radio', { name: '方案一' }) as HTMLInputElement).disabled).toBe(true)
    await act(async () => { if (outcome === false) resolve(false); else reject(new Error('private failure details')) })
    expect(screen.getByRole('alert').textContent).toContain('重试')
    expect(screen.queryByText('private failure details')).toBeNull()
    expect((screen.getByRole('radio', { name: '方案一' }) as HTMLInputElement).checked).toBe(true)
    submit()
    expect(onOptionsReply).toHaveBeenCalledTimes(2)
    await act(async () => resolve(true))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByText('已回复')).toBeTruthy()
  })

  it('preserves custom text after failure and treats only true as acceptance', async () => {
    const onOptionsReply = vi.fn(async () => undefined as unknown as boolean)
    render(<OptionsMarkdown text={fence()} onOptionsReply={onOptionsReply} />)
    fireEvent.click(screen.getByRole('radio', { name: '其他' }))
    fireEvent.change(screen.getByRole('textbox', { name: '其他内容' }), { target: { value: 'keep me' } })
    submit()
    await screen.findByRole('alert')
    expect((screen.getByRole('textbox', { name: '其他内容' }) as HTMLTextAreaElement).value).toBe('keep me')
    expect(screen.queryByText('已回复')).toBeNull()
  })
})

it('MessageItem forwards the optional text-only callback but never activates own messages or actions', async () => {
  const message = { id: '1', conversationId: 'c', author: 'agent', participants: ['agent', 'owner'], createdAt: 1800000000, text: fence() } satisfies ChatMessage
  const onOptionsReply = vi.fn(async () => true), onAction = vi.fn()
  const props = { message, onReply: vi.fn(), onCopy: vi.fn(), onOptionsReply, onAction }
  const { rerender, container } = render(<OptionsMessage {...props} mine />)
  expect(container.querySelector('pre code')).toBeTruthy()
  expect(screen.queryByRole('group')).toBeNull()
  rerender(<OptionsMessage {...props} mine={false} />)
  fireEvent.click(screen.getByRole('radio', { name: '方案一' }))
  submit()
  await screen.findByText('已回复')
  expect(onOptionsReply).toHaveBeenCalledExactlyOnceWith('选择方案\n方案一')
  expect(onAction).not.toHaveBeenCalled()
})
