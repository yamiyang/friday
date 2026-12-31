import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseMarkdown, safeLink } from '../src/lib/markdown'

const config = { question: '选择方案', choices: ['方案一', '方案二'] }
const source = JSON.stringify(config)
const fence = (value: string, info = 'options') => `\`\`\`${info}\n${value}\n\`\`\``
const parsed = (value: object) => ({ ...config, multiple: false, ...value })
const text = (value: string) => ({ type: 'text', runs: [{ text: value }] })

afterEach(() => vi.unstubAllGlobals())

it('keeps line breaks and inline styles', () => {
  expect(parseMarkdown('第一行 **强调**\n第二行 *斜* ~~删~~ `码`  \n第三行')).toEqual([
    {
      type: 'text',
      runs: [
        { text: '第一行 ' },
        { text: '强调', bold: true },
        { text: '\n第二行 ' },
        { text: '斜', italic: true },
        { text: ' ' },
        { text: '删', strike: true },
        { text: ' ' },
        { text: '码', code: true },
        { text: '\n' },
        { text: '第三行' },
      ],
    },
  ])
})

it('keeps blocks, lists, tables, references and footnotes', () => {
  const blocks = parseMarkdown(
    [
      '## Title',
      '> quoted',
      '---',
      '3. three\n4. four',
      '- [x] done\n- [ ] open\n- plain',
      '| A |\n|---|\n| B |',
      '[named][ref] ![][ref] ![alt][ref] note[^1]',
      '[ref]: https://example.org',
      '[^1]: explained',
      fence('a()\nb()', 'ts'),
    ].join('\n\n'),
  )
  const item = (marker: string, value: string) => ({ marker, blocks: [text(value)] })
  const href = 'https://example.org'
  expect(blocks).toEqual([
    { ...text('Title'), heading: 2 },
    { type: 'quote', blocks: [text('quoted')] },
    { type: 'rule' },
    { type: 'list', items: [item('3.', 'three'), item('4.', 'four')] },
    { type: 'list', items: [item('☑', 'done'), item('☐', 'open'), item('•', 'plain')] },
    { type: 'table', rows: [[[{ text: 'A' }]], [[{ text: 'B' }]]] },
    {
      type: 'text',
      runs: [
        { text: 'named', href },
        { text: ' ' },
        { text: '🖼 图片', href },
        { text: ' ' },
        { text: '🖼 alt', href },
        { text: ' note' },
        { text: '[1]' },
      ],
    },
    { type: 'list', items: [item('[1]', 'explained')] },
    { type: 'code', text: 'a()\nb()', options: undefined },
  ])
})

it('shows HTML as text and turns remote images into links', () => {
  expect(parseMarkdown('<script>alert(1)</script>')).toEqual([text('<script>alert(1)</script>')])
  expect(parseMarkdown('a <b>c</b> ![pixel](https://tracker.test/p) ![](https://a.test)')).toEqual([
    {
      type: 'text',
      runs: [
        { text: 'a ' },
        { text: '<b>' },
        { text: 'c' },
        { text: '</b>' },
        { text: ' ' },
        { text: '🖼 pixel', href: 'https://tracker.test/p' },
        { text: ' ' },
        { text: '🖼 图片', href: 'https://a.test' },
      ],
    },
  ])
})

it('opens only web and mail links', () => {
  vi.stubGlobal('location', { href: 'https://chat.example/app/' })
  expect(safeLink('https://example.org')).toBe('https://example.org/')
  expect(safeLink('mailto:a@example.org')).toBe('mailto:a@example.org')
  expect(safeLink('/docs')).toBe('https://chat.example/docs')
  for (const href of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc', 'http://'])
    expect(safeLink(href)).toBeUndefined()
})

describe('options fences', () => {
  it('accepts a closed fence and leaves the text around it alone', () => {
    expect(parseMarkdown(`前文\n\n${fence(source)}\n\n后文`)).toEqual([
      text('前文'),
      { type: 'code', text: source, options: parsed({}) },
      text('后文'),
    ])
  })

  it.each(['Options', 'OPTIONS', 'options extra', 'options {action}', 'json', 'options-extra'])(
    'keeps %s fences as code',
    (info) => {
      expect(parseMarkdown(fence(source, info))).toEqual([
        { type: 'code', text: source, options: undefined },
      ])
    },
  )

  it.each([
    '{bad json}',
    JSON.stringify({ ...config, command: 'rm -rf /' }),
    JSON.stringify({ ...config, action: 'deploy' }),
    JSON.stringify({ ...config, question: 'q'.repeat(301) }),
    JSON.stringify({ ...config, choices: ['a'.repeat(201), 'b'] }),
    JSON.stringify({ ...config, choices: ['x', 'x'] }),
    JSON.stringify({ ...config, multiple: 'false' }),
    JSON.stringify({ ...config, choices: ['only'] }),
    JSON.stringify({ ...config, choices: Array.from({ length: 9 }, (_, i) => String(i)) }),
  ])('keeps invalid options as code: %s', (value) => {
    expect(parseMarkdown(fence(value))).toEqual([{ type: 'code', text: value, options: undefined }])
  })

  it('waits for a matching closing fence', () => {
    const [tilde] = parseMarkdown('~~~options\n' + source + '\n~~~~')
    expect(tilde).toMatchObject({ options: parsed({}) })
    for (const open of [
      '~~~options\n' + source,
      '~~~options\n' + source + '\n~~',
      '````options\n' + source + '\n```',
      '```options',
      '`' + source + '`',
      '\\`\\`\\`options\n\n' + source,
    ])
      for (const block of parseMarkdown(open)) expect(block).not.toHaveProperty('options.question')
  })
})
