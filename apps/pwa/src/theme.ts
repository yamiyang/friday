import { computed, signal, standards, type StandardPalette, type Theme } from '@kinyo/ui'

function paletteFrom(c: StandardPalette | (typeof standards.colors.dark)) {
  return {
    bg: c.canvas,
    surface: c.surface,
    hover: c.hover,
    fg: c.text.primary,
    muted: c.text.secondary,
    subtle: c.text.tertiary,
    line: c.border.default,
    lineStrong: c.border.strong,
    primary: c.accent,
    primaryHover: c.accentHover,
    onPrimary: c.onAccent,
    mine: c.selected,
    code: c.code,
    ok: c.success,
    warn: c.warning,
    warnSoft: c.subtle,
    err: c.danger,
    backdrop: c.overlay,
  }
}
const day = paletteFrom(standards.colors.light)
const night = paletteFrom(standards.colors.dark)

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
    font: '500 14px ' + SANS,
  }
  const field = { ...outline, font: '400 14px ' + SANS }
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
