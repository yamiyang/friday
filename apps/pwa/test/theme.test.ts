import { expect, it } from 'vitest'
import { appColors, themeOf } from '../src/theme'

function luminance(hex: string) {
  const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255)
  const linear = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  )
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}

it('uses ratio-scaled control fonts in every theme', () => {
  for (const tone of ['outline', 'primary', 'ghost', 'danger', 'field', 'composer'] as const) {
    const font = themeOf(tone).font
    expect(font).toMatch(/^(400|500) 14pr /)
    expect(font).not.toMatch(/\d+px/)
  }
  expect(themeOf('outline').font).toMatch(/^500 14pr /)
  expect(themeOf('field').font).toMatch(/^400 14pr /)
})

it('keeps the warm app palette tokens in both schemes', () => {
  expect(appColors.light).toMatchObject({
    bg: '#f7f5ef',
    surface: '#fdfcf8',
    hover: '#efece3',
    bubbleOther: '#f4f1e8',
    fg: '#1c1c1a',
    muted: '#77736a',
    line: '#e6e2d8',
    lineStrong: '#d6d1c4',
    mine: '#efeadf',
    warnSoft: '#f8f3e7',
  })
  expect(appColors.dark).toMatchObject({
    bg: '#111111',
    surface: '#161616',
    hover: '#1e1e1e',
    bubbleOther: '#1b1b1b',
    fg: '#ece9e1',
    muted: '#8c8a84',
    line: '#262626',
    mine: '#1f1f1f',
  })
  for (const scheme of ['light', 'dark'] as const) {
    const c = appColors[scheme]
    const surface = luminance(c.surface)
    const other = luminance(c.bubbleOther)
    const hover = luminance(c.hover)
    expect(other).toBeGreaterThan(Math.min(surface, hover))
    expect(other).toBeLessThan(Math.max(surface, hover))
  }
})
