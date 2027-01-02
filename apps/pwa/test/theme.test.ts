import { typographyTier } from '@kinyo/ui'
import { expect, it } from 'vitest'
import { appColors, themeOf } from '../src/theme'

it('uses ratio-scaled control fonts in every theme', () => {
  for (const tone of ['outline', 'primary', 'ghost', 'danger', 'field', 'composer'] as const) {
    const font = themeOf(tone).font
    expect(font).toMatch(/^(400|500) 14pr /)
    expect(font).not.toMatch(/\d+px/)
  }
  expect(themeOf('outline').font).toMatch(/^500 14pr /)
  expect(themeOf('field').font).toMatch(/^400 14pr /)
  expect(typographyTier('xs').size).toBe(12)
  expect(typographyTier('sm').size).toBe(14)
})

it('keeps the warm app palette tokens in both schemes', () => {
  expect(appColors.light).toMatchObject({
    bg: '#f7f5ef',
    surface: '#fdfcf8',
    hover: '#efece3',
    bubbleOther: '#f7f5ef',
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
    bubbleOther: '#111111',
    fg: '#ece9e1',
    muted: '#8c8a84',
    line: '#262626',
    mine: '#1f1f1f',
  })
  for (const scheme of ['light', 'dark'] as const) {
    const c = appColors[scheme]
    expect(c.bubbleOther).toBe(c.bg)
    expect(c.bubbleOther).not.toBe(c.surface)
  }
})
