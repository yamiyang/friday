import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('uses compact theme-aware styles and restores native radio/checkbox dimensions', () => {
  const css = readFileSync('apps/pwa/test/reference/styles.css', 'utf8')
  const rule = (selector: string) => {
    const start = css.indexOf(`${selector} {`)
    expect(start).toBeGreaterThanOrEqual(0)
    return css.slice(start, css.indexOf('}', start) + 1)
  }
  expect(rule('.options-form')).toContain('var(--line)')
  expect(rule('.options-form')).toContain('var(--radius-sm)')
  expect(rule('.options-choice input')).toContain('width: auto')
  expect(rule('.options-choice input')).toContain('accent-color: var(--primary)')
  expect(rule('.options-form textarea')).toContain('resize: vertical')
  expect(rule('.options-form legend')).toContain('overflow-wrap: anywhere')
})
