import type { Instance } from './tree'

export function palette(dark: boolean) {
  const [bg, surface, hover, fg, muted, line, strong, mine, ok, warn, err] = dark
    ? ([
        '#111111',
        '#161616',
        '#1e1e1e',
        '#ece9e1',
        '#8c8a84',
        '#262626',
        '#343434',
        '#1f1f1f',
        '#6fbf7c',
        '#d6a649',
        '#e5735f',
      ] as const)
    : ([
        '#f7f5ef',
        '#fdfcf8',
        '#efece3',
        '#1c1c1a',
        '#8a867b',
        '#e6e2d8',
        '#d6d1c4',
        '#efeadf',
        '#3f8f4f',
        '#b07a12',
        '#c2412d',
      ] as const)
  return {
    bg,
    surface,
    hover,
    fg,
    muted,
    line,
    strong,
    mine,
    ok,
    warn,
    err,
    jade: 'color-mix(in srgb,#23957e 78%,' + fg + ')',
    indigo: 'color-mix(in srgb,#8172d0 75%,' + fg + ')',
    ink: 'color-mix(in srgb,' + muted + ' 60%,' + fg + ')',
  }
}
export type Palette = ReturnType<typeof palette>
export const family =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif'
const mono = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace'
export class Style {
  size = 14
  weight = 400
  family = family
  leading = 1.55
  line = 0
  color = ''
  bg = ''
  stroke = ''
  radius = 0
  top = 0
  left = 0
  right = 0
  bottom = 0
  mt = 0
  mb = 0
  gap = 0
  flex = 0
  w = 0
  h = 0
  minH = 0
  maxH = Infinity
  row = false
  align = 'stretch'
  justify = 'start'
  textAlign = 'left'
  alpha = 1
  scroll = false
  grip = false
  single = false
  hidden = false
  grid = 0
  pad(y: number, x = y) {
    this.top = this.bottom = y
    this.left = this.right = x
  }
  across(gap = 0, justify = 'start') {
    this.row = true
    this.gap = gap
    this.align = 'center'
    this.justify = justify
  }
  get font() {
    return this.weight + ' ' + this.size + 'px ' + this.family
  }
  get height() {
    return this.line || Math.floor(this.size * this.leading * 64) / 64
  }
}
export function style(n: Instance, p: Palette, width: number, touch: boolean) {
  const s = (n.style = new Style())
  const par = n.parent
  const a = par?.style
  const c = (key: string) => n.has(key)
  const inGroup = (k: string) => !!par?.closest(k)
  const at = (k: string) => par?.has(k)
  const t = n.type,
    b = n.props,
    mobile = width <= 760,
    small = width <= 480
  const hover = n.contains(n.tree.hover)
  const focus = n === n.tree.active
  if (a) {
    s.size = a.size
    s.weight = a.weight
    s.family = a.family
    s.color = a.color
    s.leading = a.leading
    s.line = a.line
    s.textAlign = a.textAlign
  } else s.color = p.fg
  if (t === 'raw') return s
  if (['strong', 'b', 'h1', 'h2', 'h3', 'h4', 'th', 'legend'].includes(t)) s.weight = 700
  if (t === 'small') s.size = 11.67
  if (c('muted') || c('hint')) s.color = p.muted
  if (c('small')) s.size = 12
  if (c('error') || b.role === 'alert' || c('options-error')) {
    s.color = p.err
    s.size = 13
  }
  if (t === 'svg') {
    s.w = s.h = inGroup('agent-turn') || inGroup('chat-form') ? 15 : Number(b.width) || 16
  }
  if (t === 'button') {
    s.across(6, 'center')
    s.textAlign = 'center'
  }
  if (c('btn') || (at('options-footer') && t === 'button')) {
    s.pad(c('small') ? 5 : 8, c('small') ? 11 : 15)
    s.radius = c('small') ? 7 : 8
    s.weight = 500
    if (c('small')) s.size = 12.5
    s.stroke = p.strong
    s.bg = hover ? p.hover : p.surface
    if (c('ghost')) {
      s.stroke = ''
      s.bg = hover ? p.hover : ''
    }
    if (c('primary')) {
      s.bg = s.stroke = p.fg
      s.color = p.bg
      if (hover) s.alpha = 0.88
    }
    if (c('danger')) s.color = p.err
    if (n.disabled) s.alpha = 0.45
  }
  if (c('icon-btn')) {
    s.h = 30
    s.w = inGroup('tool-body') || at('composer-image-actions') ? 31 : inGroup('bp') ? 32 : 30
    s.radius = 7
    s.size = 12
    s.color = p.muted
    if (hover || b['aria-expanded']) {
      s.bg = p.hover
      s.color = p.fg
    }
    if (at('side-head')) {
      s.stroke = p.strong
      s.color = p.fg
      s.size = 18
      s.leading = 1
    }
  }
  if (n.control) {
    s.pad(9, 12)
    s.radius = 8
    s.stroke = focus ? p.muted : p.strong
    s.bg = p.surface
    if (at('search')) {
      s.pad(7, 11)
      if (!focus) s.stroke = p.line
    }
    if (at('field')) {
      s.color = p.fg
      s.weight = 400
      s.size = small ? 16 : 14
      if (b.type === 'url' || b.name === 'model') {
        s.family = mono
        s.leading = 1.65
        if (!small) s.size = 13
      }
      if (b.readOnly) {
        s.bg = p.bg
        s.stroke = p.line
      }
    }
    if (t === 'textarea') {
      s.scroll = true
      s.grip = !touch && !at('composer')
      s.h = n.fieldHeight
    }
    if (at('composer')) {
      s.pad(14, mobile ? 12 : 20)
      s.h = mobile ? 96 : 120
      s.bg = s.stroke = ''
      s.radius = 0
    }
    if (at('request-actions')) {
      s.flex = 1
      s.pad(6, 11)
    }
    if (n.check) {
      s.w = s.h = 13
      s.pad(0)
      s.radius = b.type === 'radio' ? 8 : 2
    }
  }
  if (c('avatar')) {
    s.w = s.h = b.style.width
    s.radius = s.w / 2
    s.bg = p.hover
    s.stroke = p.line
    s.pad(1)
  }
  if (c('qr')) {
    s.w = s.h = 188
    s.pad(9)
    s.radius = 10
    s.bg = '#fff'
    s.stroke = p.line
  }
  if (c('app')) {
    s.across()
    s.align = 'stretch'
    s.bg = p.bg
  }
  if (c('sidebar')) {
    s.w = mobile ? width : 300
    s.hidden = mobile && !!at('has-selection')
  }
  if (c('main')) {
    s.flex = 1
    s.pad(1)
    s.bottom = 0
    s.bg = p.surface
    s.stroke = p.line
    s.radius = 14
    s.hidden = mobile && !at('has-selection')
  }
  if (c('side-head')) {
    s.across(8)
    s.h = 57
    s.left = 16
    s.right = 12
  }
  if (c('me')) {
    s.across(8)
    s.flex = 1
  }
  if (at('me') && t === 'strong') {
    s.size = 15
    s.weight = 650
    s.single = true
  }
  if (c('conn-dot')) {
    s.w = s.h = 8
    s.radius = 4
    s.bg = c('conn-online') ? p.ok : c('conn-offline') ? p.err : p.warn
  }
  if (c('search')) s.pad(10, 12)
  if (c('conv-list')) {
    s.flex = 1
    s.scroll = true
    s.pad(0, 6)
    s.bottom = 6
  }
  if (c('conv-empty')) {
    s.color = p.muted
    s.pad(40, 16)
    s.textAlign = 'center'
  }
  if (c('conv')) {
    s.across(10)
    s.textAlign = 'left'
    s.pad(8, 10)
    s.radius = 8
    if (hover) s.bg = p.hover
    if (c('active')) {
      s.bg = p.surface
      s.stroke = p.line
    }
  }
  if (c('conv-body')) {
    s.flex = 1
    s.gap = 1
  }
  if (c('conv-top') || c('conv-bottom')) s.across(8)
  if (c('conv-title')) {
    s.flex = 1
    s.weight = 600
    s.single = true
  }
  if (c('conv-preview')) {
    s.flex = 1
    s.size = 12.5
    s.single = true
    s.color = p.muted
  }
  if (c('conv-time')) {
    s.size = 11.5
    s.color = p.muted
  }
  if (c('badge')) {
    s.pad(1, 8)
    s.line = 18
    s.size = 11
    s.color = p.muted
    s.stroke = p.strong
    s.radius = 10
  }
  if (c('empty-main') || c('chat-empty')) {
    s.pad(24)
    s.textAlign = 'center'
    s.align = 'center'
    s.gap = c('empty-main') ? 10 : 4
    s.justify = 'center'
    s.flex = 1
    if (c('chat-empty')) s.color = p.muted
  }
  if (c('row-center') || c('row-end')) s.across(8, c('row-center') ? 'center' : 'end')
  if (c('chat')) s.flex = 1
  if (c('chat-head')) {
    s.across(8)
    s.h = 56
    s.left = mobile ? 8 : 20
    s.right = 20
    s.bottom = 1
  }
  if (c('back')) {
    s.hidden = !mobile
    s.size = 16
  }
  if (c('chat-title')) {
    s.flex = 1
    s.gap = 2
  }
  if (t === 'h2') {
    s.size = 16
    s.weight = 600
  }
  if (at('chat-title') && t === 'h2') {
    s.line = 20
    s.single = true
  }
  if (c('chat-subtitle')) {
    s.across(8)
    s.h = 18
    s.line = 16
    s.size = 12
  }
  if (c('chat-subtitle-text') || c('agent-activity')) {
    s.flex = 1
    s.single = true
    if (c('agent-activity')) s.color = p.ok
  }
  if (c('chat-head-actions')) s.across(4)
  if (c('request-banner')) {
    s.pad(12, 20)
    s.size = 13
    s.gap = 10
    s.bg = p.warn + '10'
  }
  if (c('request-actions')) s.across(8)
  if (c('messages')) {
    s.flex = 1
    s.scroll = true
    s.gap = 6
    s.pad(16, mobile ? 12 : 20)
  }
  if (c('day')) {
    s.mt = 10
    s.mb = 6
    s.textAlign = 'center'
    s.size = 11.5
    s.color = p.muted
  }
  if (c('msg')) s.align = c('mine') ? 'end' : 'start'
  if (c('msg-line')) {
    s.across(4)
    s.align = 'end'
  }
  if (c('msg-time')) {
    s.size = 10.5
    s.color = p.muted
    s.pad(0, 4)
    s.mb = 3
    s.textAlign = inGroup('mine') ? 'right' : 'left'
  }
  if (c('bubble')) {
    s.radius = 12
    s.bg = inGroup('mine') ? p.mine : p.bg
    s.pad(8, 12)
  }
  if (c('msg-actions')) {
    s.across(2)
    s.alpha =
      par?.parent?.contains(n.tree.hover) || par?.parent?.contains(n.tree.active)
        ? 1
        : touch
          ? 0.7
          : 0
  }
  if (c('quote')) {
    s.pad(2, 8)
    s.left = 10
    s.size = 12
    s.mb = 6
    s.alpha = 0.65
  }
  if (c('composer')) s.top = 1
  if (c('composer-image-actions')) {
    s.across(8, 'end')
    s.pad(6, 16)
  }
  if (c('composer-reply')) {
    s.across(8, 'between')
    s.top = 8
    s.left = 20
    s.right = 12
    s.color = p.muted
    s.size = 12.5
  }
  if (at('composer-reply') && t === 'span') {
    s.flex = 1
    s.single = true
  }
  if (c('overlay')) {
    s.align = s.justify = 'center'
    s.pad(16)
  }
  if (c('dialog')) {
    s.w = c('wide') ? 560 : 440
    s.bg = p.surface
    s.radius = 14
    s.stroke = p.line
    s.pad(1)
    s.maxH = mobile ? Infinity : 720
  }
  if (c('dialog-head')) {
    s.pad(12)
    s.left = 18
    s.bottom++
    s.across(10, 'between')
  }
  if (at('dialog-head') && t === 'h2') s.size = 15
  if (c('dialog-body')) {
    s.pad(16, 18)
    s.bottom = 20
    s.scroll = true
    s.gap = 16
  }
  if (c('toast')) {
    s.bg = p.fg
    s.color = p.bg
    s.pad(8, 16)
    s.radius = 30
    s.size = 13
  }
  if (c('chat-form') || c('personal-list') || c('personal-form')) s.gap = 14
  if (t === 'label' || c('field')) s.gap = 6
  if (c('field')) {
    s.size = 12.5
    s.weight = 500
  }
  if (inGroup('chat-form') && (t === 'p' || t === 'summary')) s.size = 13
  if (t === 'code' || t === 'pre') {
    s.family = mono
    s.size = 12
    s.leading = 1.65
  }
  if (inGroup('chat-form') && t === 'code') {
    s.pad(8)
    s.radius = 8
    s.bg = p.bg
  }
  if (c('identity') || c('hint') || c('consent')) {
    s.across(8)
    s.color = p.muted
    s.size = 12
  }
  if (at('identity') && t === 'code') s.flex = 1
  if (t === 'summary' && inGroup('chat-form')) {
    s.size = 13
    s.mb = 10
    s.left = 15
  }
  if (c('secret')) s.color = p.warn
  if (c('agent-turn') || c('personal-choice')) s.gap = 8
  if (
    c('thinking') ||
    c('failure') ||
    c('vote') ||
    (at('tool-body') && t === 'div') ||
    (inGroup('agent-turn') && (t === 'summary' || t === 'small'))
  )
    s.across(6)
  if (
    c('thinking') ||
    c('reason') ||
    c('tool-body') ||
    (inGroup('agent-turn') && t === 'summary')
  ) {
    s.size = 12
    s.color = p.muted
  }
  if (c('thinking') || (inGroup('tool') && t === 'svg' && par?.type === 'small')) s.color = p.ok
  if (c('failure')) {
    s.size = 12
    s.color = p.err
  }
  if (c('metrics')) {
    s.size = 11
    s.color = p.muted
  }
  if (inGroup('reason') && t === 'div') {
    s.left = 12
    s.mt = 6
  }
  if (c('tool')) {
    s.bg = p.surface
    s.radius = 8
    s.stroke = c('ask') ? p.warn : p.line
    s.pad(1)
  }
  if (inGroup('tool')) {
    if (t === 'summary') {
      s.pad(8, 10)
      s.color = p.fg
    }
    if (t === 'strong') {
      s.weight = 600
      s.line = 14
      s.family = mono
    }
    if (t === 'small') {
      s.size = 11
      s.color = inGroup('ask') ? p.warn : p.muted
    }
    if (t === 'pre') {
      s.mt = s.mb = 4
      s.leading = 1.6
      s.color = p.fg
      s.maxH = 240
      s.scroll = true
    }
  }
  if (c('tool-body')) {
    s.left = s.right = 10
    s.bottom = 8
  }
  if (at('tool-body') && t === 'div') s.justify = 'between'
  if (c('vote')) {
    s.justify = 'end'
    s.left = s.bottom = s.right = 10
  }
  if (c('host-warning')) {
    s.flex = 1
    s.size = 12
    s.color = p.warn
  }
  if (inGroup('md')) {
    if (at('md') && par?.children.at(-1) !== n) s.mb = 8
    if (t === 'pre') {
      s.pad(9, 11)
      s.bg = p.fg + '12'
      s.radius = 8
    }
    if (t === 'blockquote') {
      s.left = 12
      s.alpha = 0.85
    }
    if (t === 'li') s.left = 20
  }
  if (c('options-form')) {
    s.pad(11)
    s.stroke = p.line
    s.radius = 8
    s.mt = s.mb = 6
  }
  if (c('options-choice') || c('options-footer')) s.across(8)
  if (c('options-choice')) s.pad(4, 0)
  if (c('options-footer')) {
    s.mt = 8
    s.size = 12
  }
  if (c('options-choices')) s.gap = 4
  if (c('options-status')) {
    s.color = p.ok
    s.size = 12
  }
  if (c('load-more')) s.textAlign = 'center'
  if (c('personal-settings')) s.gap = 16
  if (c('tabs')) {
    s.across(2)
    s.pad(4)
    s.bg = p.bg
    s.stroke = p.line
    s.radius = 10
  }
  if (c('tab')) {
    s.flex = 1
    s.h = 34
    s.weight = 500
    s.radius = 7
    s.color = p.muted
    if (c('active')) {
      s.color = p.fg
      s.bg = p.surface
      s.stroke = p.line
    }
  }
  if (c('personal-remote')) {
    s.top = 11
    s.align = 'center'
  }
  if (at('personal-remote')) s.color = p.muted
  if (c('personal-fields')) {
    s.across(12)
    s.align = 'start'
  }
  if (at('personal-fields')) s.flex = n === par!.children[0] ? 3 : 2
  if (
    c('personal-heading') ||
    c('personal-actions') ||
    c('personal-preview') ||
    c('personal-linked')
  )
    s.across(8)
  if (c('personal-heading')) s.justify = 'between'
  if (c('personal-preview')) s.gap = 10
  if (c('personal-linked')) s.color = p.ok
  if (c('personal-confirm')) {
    s.gap = 12
    s.pad(13)
    s.stroke = p.line
    s.radius = 10
    s.bg = p.bg
  }
  if (c('personal-note')) {
    s.across(6)
    s.color = p.muted
    s.size = 12
  }
  if (t === 'p' && (at('personal-form') || at('personal-confirm')) && !c('personal-note')) {
    s.size = 13
    s.leading = 1.65
  }
  if (c('personal-counter')) {
    s.mt = -10
    s.textAlign = 'right'
  }
  if (at('personal-actions') && c('primary')) {
    s.flex = 1
    s.minH = 40
  }
  if (inGroup('personal-editor') && c('personal-actions')) {
    s.pad(13, 0)
    s.bottom = 16
    s.mb = -16
  }
  if (inGroup('personal-list') && t === 'li') s.top = 1
  if (c('personal-contact')) {
    s.across(12)
    s.textAlign = 'left'
    s.pad(10, 6)
    s.radius = 8
    s.flex = 1
    if (hover || b['aria-current']) s.bg = p.hover
  }
  if (inGroup('history-list') && t === 'li') s.across(6)
  if (at('personal-contact') && t === 'span' && !c('avatar')) s.flex = 1
  if (inGroup('personal-contact')) {
    if (t === 'strong' || t === 'small') s.single = true
    if (t === 'small' || t === 'svg') s.color = p.muted
    if (t === 'small' && inGroup('history-list') && par?.type === 'span') s.mt = 4
  }
  if (c('bp')) {
    s.size = 13
    s.leading = 1.5
    s.gap = 14
  }
  if (
    c('bp-line') ||
    c('bp-tabs') ||
    c('bp-hero') ||
    c('bp-night') ||
    c('bp-edge') ||
    (inGroup('bp') && t === 'summary')
  )
    s.across(10)
  if (c('bp-line') || (inGroup('bp') && t === 'summary')) s.justify = 'between'
  if (c('bp-line') && small) s.gap = 6
  if (c('bp-owner')) s.flex = 1
  if (at('bp-owner') && t === 'strong') {
    s.size = 16
    s.single = true
  }
  if (
    inGroup('bp') &&
    (t === 'small' ||
      t === 'p' ||
      (t === 'span' && (inGroup('bp-metrics') || inGroup('bp-gauge') || at('bp-line'))))
  ) {
    s.size = 12
    s.color = p.ink
  }
  if (t === 'h4') {
    s.size = 13
    s.weight = 620
  }
  if (c('bp-tabs')) {
    s.pad(3)
    s.gap = 2
    s.radius = 10
    s.bg = p.hover
  }
  if (at('bp-tabs')) {
    s.flex = 1
    s.pad(small ? 6 : 7, small ? 2 : 7)
    s.radius = 8
    s.color = p.ink
    if (b['aria-pressed']) {
      s.bg = p.surface
      s.color = p.fg
      s.weight = 600
    }
  }
  if (c('bp-hero') || c('bp-night')) {
    s.pad(small ? 13 : 18, small ? 13 : 21)
    s.gap = small ? 14 : c('bp-hero') ? 24 : 16
    s.radius = 14
    s.stroke = p.line
  }
  if (c('bp-gauge')) {
    s.w = s.h = small ? 76 : 96
    s.pad(small ? 6 : 8)
  }
  if (at('bp-gauge')) {
    s.flex = 1
    s.bg = p.surface
    s.radius = 50
    s.justify = s.align = 'center'
  }
  if (inGroup('bp-gauge') && t === 'strong') {
    s.size = small ? 22 : 27
    s.leading = 1.15
    s.weight = 570
  }
  if (c('bp-mood')) s.flex = 1
  if (at('bp-mood') && t === 'h3') {
    s.size = 21
    s.mb = 2
  }
  if (at('bp-mood') && c('bp-line')) {
    s.size = 12
    s.mt = 10
    s.mb = 5
  }
  if (c('bp-track')) {
    s.h = 6
    s.radius = 8
    s.bg = p.line
  }
  if (at('bp-track')) {
    s.h = 6
    s.radius = 8
    s.bg = inGroup('bp-mood') ? '#dc9953' : p.indigo
  }
  if (c('bp-rhythm')) {
    s.across(4)
    s.mt = -5
  }
  if (at('bp-rhythm')) {
    s.h = 10
    s.radius = 3
    s.flex = 1
    s.bg = c('delivered') ? p.jade : c('interrupted') ? p.err : p.warn
  }
  if (c('bp-metrics')) {
    s.grid = small ? 2 : 4
    s.gap = 6
  }
  if (at('bp-metrics')) {
    s.bg = p.bg
    s.radius = 8
    s.pad(9, 10)
    s.gap = 2
  }
  if (inGroup('bp-metrics') && t === 'b') {
    s.size = 15
    s.weight = 530
  }
  if (c('bp-drives')) s.gap = 8
  if (at('bp-drives')) s.across()
  if (par?.parent?.has('bp-drives')) {
    if (c('bp-track')) s.flex = 1
    else s.w = t === 'b' ? 43 : 44
    if (t === 'b') {
      s.textAlign = 'right'
      s.weight = 500
    }
  }
  if (c('bp-expand')) s.top = 13
  if (inGroup('bp-expand') && t === 'summary') s.weight = 550
  if (inGroup('bp-expand') && t === 'h4') {
    s.mt = 12
    s.mb = 8
  }
  if (c('bp-note')) {
    s.left = 15
    s.right = 12
    s.top = s.bottom = 9
    s.bg = p.bg
    s.radius = 8
  }
  if (c('bp-night') && t === 'div') s.gap = 16
  if ((at('bp-night') && t === 'svg') || (at('bp-edge') && t === 'svg')) s.color = p.indigo
  if (inGroup('bp-night') && t === 'h4') s.mb = 4
  if (c('bp-edge')) {
    s.pad(9, 10)
    s.radius = 7
    s.bg = p.bg
  }
  if (t === 'table') {
    s.size = 12
    s.mt = s.mb = 12
  }
  if (t === 'tr') s.across()
  if (t === 'th' || t === 'td') {
    s.flex = inGroup('bp') && [0, 2].includes(par!.children.indexOf(n)) ? 1.83 : 1
    s.pad(7, 0)
    s.bottom = 8
    s.textAlign = par?.children[0] === n ? 'left' : 'right'
  }
  return s
}
