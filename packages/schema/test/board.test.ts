import { describe, expect, it } from 'vitest'
import {
  fillData,
  MAX_BOARD_LENGTH,
  parseBoard,
  renderCard,
  type Card,
  type Template,
} from '../src/index'

const card = (ui: Template, when?: string): Card => ({
  slot: 'composer.top',
  ui,
  ...(when && { when }),
})
const show = (ui: Template, data = {}, session = {}, when?: string) =>
  renderCard(card(ui, when), { public: data, session })
const text = (value: string, when?: string): Template => ({
  type: 'text',
  text: value,
  ...(when && { when }),
})

describe('boards', () => {
  it('accepts declared cards and refuses code, unknown fields and large input', () => {
    const board = { data: { any: [1, { deep: true }] }, cards: [card(text('{{public.any.0}}'))] }
    expect(parseBoard(board)).toEqual(board)
    for (const bad of [
      null,
      { data: [], cards: [] },
      { data: {}, cards: [{ slot: 'approval', ui: text('x') }] },
      { data: {}, cards: [card({ type: 'button', label: 'x', action: 'x' } as never)] },
      { data: {}, cards: [card(text('x', 'alert(1)'))] },
      { data: {}, cards: [{ ...card(text('x')), script: 'x' }] },
      { data: {}, cards: Array(17).fill(card(text('x'))) },
      { data: { x: 'x'.repeat(MAX_BOARD_LENGTH) }, cards: [] },
    ])
      expect(parseBoard(bad)).toBeUndefined()
  })

  it('keeps public and session data apart', () => {
    const both = text('{{public.name}} / {{ session.name }}')
    expect(show(both, { name: 'A' }, { name: 'B' })).toEqual({ type: 'text', text: 'A / B' })
    expect(show(both, { name: 'A' })).toEqual({ type: 'text', text: 'A / ' })
    expect(show(text('{{session.name}}'), { name: 'A' })).toBeUndefined()
  })

  it('prints plain values only and never reaches a prototype', () => {
    const data = { n: 0.256, yes: true, none: null, list: [1] }
    expect(show(text('{{public.n | percent}} {{public.n}} {{public.yes}}'), data)).toMatchObject({
      text: '26% 0.256 true',
    })
    for (const path of ['none', 'list', 'constructor.name', 'yes.length', 'toString'])
      expect(show(text(`{{public.${path}}}`), data)).toBeUndefined()
    expect(show(text('{{public.yes | percent}} {{other.x}}'), data)).toMatchObject({
      text: 'true {{other.x}}',
    })
  })

  it.each([
    ['public.on', true],
    ['!public.on', false],
    ['public.off', false],
    ['public.empty', false],
    ['public.list', true],
    ['public.mood == happy', true],
    ['public.mood != happy', false],
    ['public.mood == sad', false],
    ['public.missing != x', true],
  ])('evaluates %s', (when, expected) => {
    const data = { on: 1, off: 0, empty: [], list: [0], mood: 'happy' }
    expect(!!show(text('x', when), data)).toBe(expected)
    expect(!!show(text('x'), data, {}, when)).toBe(expected)
  })

  it('repeats a view for each entry and drops parts without content', () => {
    const memo: Template = {
      type: 'column',
      children: [
        {
          type: 'each',
          of: 'public.memo',
          ui: { ...text('· {{item.text}}', 'item.text'), tone: 'info' },
        },
        { type: 'row', children: [text('{{public.none}}')] },
        { type: 'badge', text: 'ok' },
        { type: 'markdown', text: '**{{public.title}}**' },
      ],
    } as Template
    expect(show(memo, { title: 'T', memo: [{ text: 'a' }, { text: '' }, { text: 'b' }] })).toEqual({
      type: 'column',
      children: [
        { type: 'text', text: '· a', tone: 'info' },
        { type: 'text', text: '· b', tone: 'info' },
        { type: 'badge', text: 'ok' },
        { type: 'markdown', text: '**T**' },
      ],
    })
    const each: Template = { type: 'each', of: 'public.memo', ui: text('{{item}}') }
    expect(show(each, { memo: ['a', 'b'] })).toMatchObject({ type: 'column', children: [{}, {}] })
    expect(show(each, { memo: 'a' })).toBeUndefined()
  })

  it('clamps progress and hides it without a number', () => {
    const bar = (value: number | string, label?: string): Template => ({
      type: 'progress',
      value,
      label,
    })
    expect(show(bar('{{public.p}}', '{{public.p | percent}}'), { p: 0.5 })).toEqual({
      type: 'progress',
      value: 0.5,
      label: '50%',
    })
    expect(show(bar(7))).toEqual({ type: 'progress', value: 1 })
    expect(show(bar('{{public.p}}', '{{public.none}}'), { p: -1 })).toEqual({
      type: 'progress',
      value: 0,
    })
    expect(show(bar('{{public.p}}'))).toBeUndefined()
    expect(show(bar('{{public.p}}'), { p: 'many' })).toBeUndefined()
  })

  it('formats counts and times, and leaves other values alone', () => {
    const data = { list: [1, 2], at: 1700000000000, word: 'x' }
    expect(show(text('{{public.list | count}}'), data)).toMatchObject({ text: '2' })
    expect(show(text('{{public.word | count}}'), data)).toBeUndefined()
    expect(show(text('{{public.at | time}}'), data)).toMatchObject({
      text: expect.stringMatching(/11月1[45]日/),
    })
    expect(show(text('{{public.word | time}}'), data)).toMatchObject({ text: 'x' })
  })

  it('fills the parts of a page and takes a tone from data only if it exists', () => {
    const data = { n: 0.5, tone: 'danger', odd: 'pink', none: '' }
    const page: Template = {
      type: 'column',
      children: [
        { type: 'text', text: 'a', strong: true, tone: '{{public.tone}}' },
        { type: 'mark', label: 'b', tone: '{{public.odd}}' },
        { type: 'metric', label: 'c', text: '{{public.n | percent}}', value: '{{public.n}}' },
        { type: 'metric', label: 'd', text: 'x' },
        { type: 'metric', label: 'e', text: 'x', value: '{{public.none}}' },
        { type: 'metric', label: 'f', text: '{{public.none}}' },
        { type: 'gauge', label: 'g', text: '5', value: 0.5 },
        { type: 'gauge', label: 'h', text: '5', value: '{{public.none}}' },
        { type: 'grid', children: [text('i')] },
        { type: 'grid', columns: 3, children: [text('')] },
        {
          type: 'fold',
          title: '{{public.tone}}',
          children: [{ type: 'box', children: [text('j')] }],
        },
      ],
    }
    expect(parseBoard({ data, cards: [card(page)] })).toBeDefined()
    expect(show(page, data)).toEqual({
      type: 'column',
      children: [
        { type: 'text', text: 'a', strong: true, tone: 'danger' },
        { type: 'mark', label: 'b' },
        { type: 'metric', label: 'c', text: '50%', value: 0.5 },
        { type: 'metric', label: 'd', text: 'x' },
        { type: 'metric', label: 'e', text: 'x' },
        { type: 'gauge', label: 'g', text: '5', value: 0.5 },
        { type: 'grid', columns: 2, children: [{ type: 'text', text: 'i' }] },
        {
          type: 'fold',
          title: 'danger',
          children: [{ type: 'box', children: [{ type: 'text', text: 'j' }] }],
        },
      ],
    })
    expect(fillData({}, [card(page)], 'public')).toEqual({ tone: '', odd: '', n: 0, none: 0 })
    expect(fillData({}, [card(text('{{public.l | count}}'))], 'public')).toEqual({ l: [] })
  })

  it('stops hostile nesting instead of freezing the page', () => {
    let ui: Template = text('x')
    for (let i = 0; i < 5; i++) ui = { type: 'each', of: 'public.l', ui }
    const started = performance.now()
    expect(show(ui, { l: Array(32).fill(1) })).toBeUndefined()
    let deep: Template = text('x')
    for (let i = 0; i < 12; i++) deep = { type: 'column', children: [deep] }
    expect(show(deep)).toBeUndefined()
    expect(performance.now() - started).toBeLessThan(500)
  })
})

describe('blank data', () => {
  const cards = [
    card(
      {
        type: 'column',
        children: [
          text('{{public.title}} {{session.other}}', 'public.flags.open'),
          { type: 'progress', value: '{{public.goal.done}}', label: '{{public.goal.name}}' },
          { type: 'progress', value: 1 },
          { type: 'each', of: 'public.memo', ui: text('{{item}}', 'item') },
          {
            type: 'each',
            of: 'public.songs',
            ui: {
              type: 'row',
              children: [text('{{item.name}}'), text('{{public.unit}}', 'item.liked')],
            },
          },
        ],
      },
      'public.mood == happy',
    ),
  ]

  it('adds an empty value for everything a card reads from this board', () => {
    expect(fillData({}, cards, 'public')).toEqual({
      title: '',
      flags: { open: false },
      goal: { done: 0, name: '' },
      memo: [''],
      songs: [{ name: '', liked: false }],
      unit: '',
      mood: '',
    })
    expect(fillData({}, cards, 'session')).toEqual({ other: '' })
  })

  it('keeps what the owner wrote and leaves unusual paths alone', () => {
    const data = { title: 'mine', goal: 'text', memo: ['a'] }
    const next = fillData(data, cards, 'public')
    expect(next).toMatchObject(data)
    expect(data).toEqual({ title: 'mine', goal: 'text', memo: ['a'] })
    const odd = [
      card(text('{{public.list.0}} {{public.0.x}} {{public}}', 'session.x'), 'session.y'),
    ]
    expect(fillData({}, odd, 'public')).toEqual({})
  })
})
