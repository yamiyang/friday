import { computed, signal } from '@kinyo/ui'
import type { Theme } from '@kinyo/ui'

const day = {
  bg: '#f7f5ef',
  surface: '#fdfcf8',
  hover: '#efece3',
  fg: '#1c1c1a',
  muted: '#77736a',
  subtle: '#7e7a71',
  line: '#e6e2d8',
  lineStrong: '#d6d1c4',
  primary: '#1c1c1a',
  primaryHover: '#3a3935',
  onPrimary: '#f7f5ef',
  mine: '#efeadf',
  code: 'rgba(28, 28, 26, 0.07)',
  ok: '#3f8f4f',
  warn: '#8f620c',
  warnSoft: '#f8f3e7',
  err: '#c2412d',
  backdrop: 'rgba(28, 28, 26, 0.35)',
}
const night: typeof day = {
  bg: '#111111',
  surface: '#161616',
  hover: '#1e1e1e',
  fg: '#ece9e1',
  muted: '#8c8a84',
  subtle: '#817f78',
  line: '#262626',
  lineStrong: '#343434',
  primary: '#ece9e1',
  primaryHover: '#cfccc4',
  onPrimary: '#111111',
  mine: '#1f1f1f',
  code: 'rgba(236, 233, 225, 0.09)',
  ok: '#6fbf7c',
  warn: '#d6a649',
  warnSoft: '#211e18',
  err: '#e5735f',
  backdrop: 'rgba(0, 0, 0, 0.6)',
}

export const SANS =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif"
export const MONO = "ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace"

export const dark = signal(false)
export const viewport = signal({ width: 1280, height: 800 })
export const palette = computed(() => (dark.value ? night : day))
export const narrow = computed(() => viewport.value.width <= 760)

export type Tone = 'primary' | 'outline' | 'ghost' | 'danger'
/** Kinyo controls take their colours from a theme object. Reuse one object per tone. */
const themes = computed(() => {
  const c = palette.value
  const outline: Partial<Theme> = {
    accent: c.fg,
    hover: c.primaryHover,
    text: c.fg,
    muted: c.muted,
    border: c.lineStrong,
    surface: c.surface,
    soft: c.hover,
    font: '500 13pr ' + SANS,
  }
  const field = { ...outline, font: '400 14pr ' + SANS }
  return {
    outline,
    primary: { ...outline, accent: c.primary, surface: c.onPrimary },
    ghost: { ...outline, border: 'transparent', surface: 'transparent', text: c.muted },
    danger: { ...outline, text: c.err },
    field,
    composer: { ...field, fieldChrome: false },
  }
})
export const themeOf = (tone: Tone | 'field' | 'composer') => themes.value[tone]
