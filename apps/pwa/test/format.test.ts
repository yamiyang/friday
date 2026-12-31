import { expect, it } from 'vitest'
import { clock, dayLabel, daysBetween, listTime, previewText, shortNpub } from '../src/lib/format'

const now = new Date(2026, 9, 29, 15, 30)
const at = (...args: [number, number, number, number?, number?]) =>
  new Date(args[0], args[1], args[2], args[3] ?? 0, args[4] ?? 0).getTime() / 1000

it('formats list times and day labels in local time', () => {
  expect(daysBetween(at(2026, 9, 29, 0, 1), now)).toBe(0)
  expect(clock(at(2026, 9, 29, 9, 5))).toBe('09:05')
  expect(listTime(at(2026, 9, 29, 9, 5), now)).toBe('09:05')
  expect(listTime(at(2026, 9, 28, 23), now)).toBe('昨天')
  expect(listTime(at(2026, 0, 2), now)).toBe('1月2日')
  expect(listTime(at(2025, 11, 31), now)).toBe('2025/12/31')
  expect(dayLabel(at(2026, 9, 29, 1), now)).toBe('今天')
  expect(dayLabel(at(2026, 9, 28, 1), now)).toBe('昨天')
  expect(dayLabel(at(2026, 2, 3), now)).toBe('2026年3月3日')
})

it('previews markdown as plain text', () => {
  expect(previewText('**hi** [link](http://x) ![p](http://i)\n- a\n1. b\n```js\nx\n```')).toBe(
    'hi link [图片] a b [代码]',
  )
  expect(previewText('x'.repeat(10), 5)).toBe('xxxx…')
  expect(shortNpub('ab'.repeat(32))).toMatch(/^npub1.{7}….{6}$/)
})
