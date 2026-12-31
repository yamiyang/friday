// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { createIdentity } from '@friday/core'
import { App } from '../src/App'
import type { Direct } from '../src/direct'
import { LocalDraft } from '../src/lib/drafts'
afterEach(cleanup)
it('keeps the original conversation list, mobile back stack, header and full-height composer', () => {
  const identity = createIdentity().identity
  const direct = {
    identity,
    name: 'Alice',
    start: vi.fn(async () => {}),
    stop: vi.fn(),
    draft: (id: string) => new LocalDraft(localStorage, identity, id),
  }
  const { container } = render(<App direct={direct as unknown as Direct} reload={vi.fn()} />)
  expect(
    container.querySelector('.app:not(.has-selection) .sidebar .side-head .me strong')!.textContent,
  ).toBe('Alice')
  expect(container.querySelector('.search input')?.getAttribute('placeholder')).toBe('搜索会话')
  fireEvent.click(screen.getByTestId('agent'))
  expect(
    container.querySelector('.app.has-selection .main .chat .chat-head .chat-title h2')!
      .textContent,
  ).toBe('Friday')
  expect(container.querySelector('.chat .messages')).toBeTruthy()
  expect(container.querySelector('.chat .composer textarea')?.getAttribute('placeholder')).toBe(
    '输入消息，Enter 发送，Shift+Enter 换行',
  )
  fireEvent.click(screen.getByLabelText('返回'))
  expect(container.querySelector('.app.has-selection')).toBeNull()
  const css = readFileSync('apps/pwa/test/reference/styles.css', 'utf8')
  expect(css).toContain('grid-template-columns: 300px 1fr')
  expect(css).toContain('@media (max-width: 760px)')
  expect(css).toContain('@media (prefers-color-scheme: dark)')
  expect(css).toContain('.app:not(.has-selection) .main')
})

it('describes Agent conversations and encrypted private messages consistently in the page metadata', () => {
  const page = readFileSync('apps/pwa/index.html', 'utf8')
  expect(page).toContain('Being 对话与端到端加密私聊')
})
