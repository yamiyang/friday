import { expect, it } from 'vitest'
import { createFeed } from '../src/cards/plugins/execution-live/feed'

const snapshot = (detail: string, truncated = false) => ({ detail, truncated, recent: [] })

it('reveals new graphemes over the broadcast interval without retyping the prefix', () => {
  const feed = createFeed()
  feed.update(snapshot('初始'), 0)
  feed.advance(200)
  feed.update(snapshot('初始👩‍💻好'), 300)
  feed.advance(400)
  expect(feed.rows).toMatchObject([{ text: '初始👩‍💻' }])
  feed.update(snapshot('初始👩‍💻好世界'), 420)
  feed.advance(620)
  expect(feed.rows).toMatchObject([{ text: '初始👩‍💻好世界' }])
  expect(feed.advance(640)).toBe(false)
})

it('keeps earlier steps visible, updates existing calls in place and bounds local scrollback', () => {
  const feed = createFeed()
  feed.update(snapshot('准备中'), 0)
  const call = { id: '1', name: '读取文件', status: '执行中' }
  feed.update({ ...snapshot(''), recent: [call] }, 30)
  feed.update({ ...snapshot('读取完毕'), recent: [{ ...call, status: '已完成' }] }, 50)
  feed.advance(250)
  expect(feed.rows).toMatchObject([
    { text: '准备中' },
    { call: { status: '已完成' } },
    { text: '读取完毕' },
  ])
  for (let i = 2; i < 50; i++)
    feed.update({ ...snapshot(''), recent: [{ ...call, id: String(i) }] }, 300)
  expect(feed.rows).toHaveLength(12)
})

it('does not reinsert an evicted tool while it remains in the server snapshot', () => {
  const feed = createFeed()
  const recent = [{ id: 'old', name: 'read', status: '已完成' }]
  for (let i = 0; i < 15; i++) {
    feed.update({ ...snapshot(''), recent }, i * 300)
    feed.update({ ...snapshot('步骤' + i), recent }, i * 300)
    feed.advance(i * 300 + 200)
  }
  expect(feed.rows.some((row) => 'call' in row)).toBe(false)
})

it('appends only the new suffix across rolling windows and starts a fresh block at the cap', () => {
  const feed = createFeed()
  feed.update(snapshot('abac'), 0)
  feed.advance(200)
  feed.update(snapshot('acde', true), 300)
  feed.advance(500)
  expect(feed.rows).toMatchObject([{ text: 'abacde' }])
  feed.update(snapshot('acde' + 'x'.repeat(1996), true), 600)
  feed.advance(800)
  feed.update(snapshot('cde' + 'x'.repeat(1996) + 'y', true), 900)
  feed.advance(1100)
  expect(feed.rows.at(-1)).toMatchObject({ text: 'y' })
})
