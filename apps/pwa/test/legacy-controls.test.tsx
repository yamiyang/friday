// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Dialog } from '../src/components/Dialog'
import { Markdown } from '../src/components/Markdown'
import { MessageItem } from '../src/components/MessageItem'
import { OptionsForm } from '../src/components/OptionsForm'

afterEach(cleanup)

it('uses the wide busy dialog layout without treating clicks on its contents as dismissal', () => {
  const onClose = vi.fn()
  const view = render(
    <Dialog title="设置" wide busy onClose={onClose}>
      Details
    </Dialog>,
  )
  const dialog = screen.getByRole('dialog', { name: '设置' })
  expect(dialog.classList.contains('wide')).toBe(true)
  expect(dialog.getAttribute('aria-busy')).toBe('true')
  fireEvent.mouseDown(screen.getByText('Details'))
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.mouseDown(dialog.parentElement!)
  expect(onClose).toHaveBeenCalledOnce()
  view.unmount()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledOnce()
})

it('keeps a pending reply and local author avatar visible while the quoted history loads', () => {
  const message = { id: 'two', text: 'Reply', createdAt: 1000, replyTo: 'one' }
  const props = { message, mine: false, author: 'Alice', authorSeed: '123' }
  const view = render(<MessageItem {...props} pending />)
  expect(screen.getByLabelText('等待发送').closest('time')).toBeTruthy()
  const avatar = screen.getByText('Alice').querySelector('img')!
  expect(avatar.width).toBe(20)
  expect(avatar.src).toMatch(/^data:image\/svg\+xml,/)
  expect(screen.getByText('回复了一条较早的消息')).toBeTruthy()
  const replied = { name: 'Bob', text: '**Intro**\n' + 'x'.repeat(70) }
  view.rerender(<MessageItem {...props} replied={replied} />)
  expect(screen.queryByLabelText('等待发送')).toBeNull()
  expect(screen.getByText('Bob').closest('.quote')?.textContent).toBe(
    'Bob Intro ' + 'x'.repeat(53) + '…',
  )
  expect(screen.getByText('Reply')).toBeTruthy()
})

it('uses a readable link for a remote image with no alt text and never loads it automatically', () => {
  const { container } = render(<Markdown text="![](https://images.example/tracker)" />)
  const link = screen.getByRole('link', { name: /图片/ })
  expect(link.getAttribute('href')).toBe('https://images.example/tracker')
  expect(link.getAttribute('rel')).toContain('noreferrer')
  expect(container.querySelector('img')).toBeNull()
})

const options = { question: 'Choose', choices: ['Alpha', 'Beta'], multiple: true }
const fence = '~~~options\n' + JSON.stringify(options) + '\n'

it('activates tilde options only after a matching closing fence arrives', () => {
  const onOptionsReply = vi.fn()
  const view = render(<Markdown text={fence} onOptionsReply={onOptionsReply} />)
  expect(screen.queryByRole('group')).toBeNull()
  expect(view.container.querySelector('pre code')?.textContent).toContain('Alpha')
  view.rerender(<Markdown text={fence + '~~~~'} onOptionsReply={onOptionsReply} />)
  expect(screen.getByRole('group', { name: options.question })).toBeTruthy()
  expect(onOptionsReply).not.toHaveBeenCalled()
})

it('removes deselected options and freezes the submitted selection even within one React batch', async () => {
  let finish!: (accepted: boolean) => void
  const onOptionsReply = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve
      }),
  )
  render(<OptionsForm options={options} onOptionsReply={onOptionsReply} />)
  const alpha = screen.getByRole('checkbox', { name: 'Alpha' }) as HTMLInputElement
  const beta = screen.getByRole('checkbox', { name: 'Beta' }) as HTMLInputElement
  fireEvent.click(alpha)
  fireEvent.click(beta)
  fireEvent.click(alpha)
  expect(alpha.checked).toBe(false)
  expect(beta.checked).toBe(true)
  const submit = screen.getByRole('button', { name: '提交' })
  act(() => {
    submit.click()
    alpha.click()
  })
  expect(onOptionsReply).toHaveBeenCalledExactlyOnceWith('Choose\nBeta')
  expect(alpha.checked).toBe(false)
  expect(beta.disabled).toBe(true)
  await act(async () => finish(false))
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(alpha.checked).toBe(false)
  expect(beta.checked).toBe(true)
})
