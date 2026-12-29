// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { Markdown } from '../src/components/Markdown'

afterEach(cleanup)
it('renders soft line breaks as actual br elements around inline Markdown', () => {
  const { container } = render(<Markdown text={'第一行 **强调**\n第二行 [链接](https://example.com)\n第三行'} />)
  expect(container.querySelectorAll('p br')).toHaveLength(2)
  expect(container.querySelector('strong')?.textContent).toBe('强调')
  expect(container.querySelector('p')?.textContent).toBe('第一行 强调\n第二行 链接\n第三行')
})
it('preserves code, paragraphs, lists, hard breaks and GFM while rejecting XSS and tracking images', () => {
  const { container } = render(<Markdown text={'```ts\na()\nb()\n```\n\n- one\n  continued\n- two\n\nparagraph\n\nnext  \nline\n\n| A |\n|---|\n| B |\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1)) ![pixel](https://tracker.test/pixel)'} />)
  expect(container.querySelector('pre code')?.textContent).toBe('a()\nb()\n')
  expect(container.querySelector('pre br')).toBeNull()
  expect(container.querySelectorAll('li')).toHaveLength(2)
  expect(container.querySelectorAll('li br')).toHaveLength(1)
  expect(container.querySelectorAll('p br')).toHaveLength(1)
  expect(container.querySelectorAll('table')).toHaveLength(1)
  expect(container.querySelector('script')).toBeNull()
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('a[href^="javascript:"]')).toBeNull()
})
