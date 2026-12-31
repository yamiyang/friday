// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import type { ChatMessage } from '@friday/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MessageItem } from '../src/components/MessageItem'

afterEach(cleanup)
const message = { id: '1', conversationId: 'c', author: 'a', participants: ['a', 'b'], createdAt: 1800000000, text: '正文' } satisfies ChatMessage
const css = readFileSync('apps/pwa/test/reference/styles.css', 'utf8')
function rule(selector: string) {
  const start = css.indexOf(`${selector} {`)
  return css.slice(start, css.indexOf('}', start) + 1)
}
it.each([false, true])('puts one timestamp above and outside the bubble (mine=%s), retaining SVG actions', (mine) => {
  const onReply = vi.fn(), onCopy = vi.fn()
  const { container } = render(<MessageItem message={message} mine={mine} author="Alice" onReply={onReply} onCopy={onCopy} />)
  const bubble = container.querySelector('.bubble')!
  const time = container.querySelector('time')!
  expect(time.closest('.bubble')).toBeNull()
  expect(time.parentElement).toBe(bubble.parentElement)
  expect(time.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(container.querySelectorAll('time')).toHaveLength(1)
  expect(time.getAttribute('dateTime')).toBe(new Date(message.createdAt * 1000).toISOString())
  for (const name of ['回复', '复制']) expect(screen.getByRole('button', { name }).querySelector('svg')).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '回复' }))
  fireEvent.click(screen.getByRole('button', { name: '复制' }))
  expect(onReply).toHaveBeenCalledTimes(1)
  expect(onCopy).toHaveBeenCalledTimes(1)
})
it('removes only the search-area bottom divider, preserves input styling and aligns the header with 57px height', () => {
  expect(rule('.side-head')).toContain('height: 57px')
  expect(rule('.side-head')).toContain('border-top: 1px solid transparent')
  expect(rule('.side-head')).toContain('margin-top: env(safe-area-inset-top)')
  expect(rule('.side-head')).toContain('flex-shrink: 0')
  expect(rule('.search')).toContain('padding: 10px 12px')
  expect(rule('.conv-list')).toContain('padding: 0 6px 6px')
  expect(rule('.side-head')).toContain('border-bottom: 1px solid var(--line)')
  expect(rule('.search')).toContain('border-bottom: 0')
  expect(rule('.search input')).toContain('border-color: var(--line)')
  expect(rule('.search input')).not.toMatch(/border: none|box-shadow: none|outline: none/)
})
it('removes bubble outlines and renders small outside timestamps', () => {
  expect(rule('.bubble')).toContain('border: none')
  expect(rule('.bubble')).toContain('padding: 8px 12px')
  expect(rule('.msg.mine .bubble')).not.toContain('border-color')
  expect(rule('.msg-time')).toContain('font-size: 10.5px')
})
