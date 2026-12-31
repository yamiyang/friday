import { emptyBoard, renderCard, fillData } from '@friday/schema'
import { afterEach, expect, it, vi } from 'vitest'
import { templates } from '../src/cards/templates'

afterEach(() => vi.unstubAllGlobals())

it.each(Object.keys(templates))(
  'starts %s empty and shows it once filled, in either board',
  (name) => {
    for (const scope of ['public', 'session'] as const) {
      const card = templates[name]!(scope)
      const blank = fillData({}, [card], scope)
      const boards = { public: {}, session: {} }
      expect(Object.keys(blank)).toHaveLength(1)
      expect(renderCard(card, { ...boards, [scope]: blank })).toBeUndefined()
      const filled = {
        memo: ['买票', ''],
        status: '忙',
        message: '**hi**',
        goal: { name: '读书', progress: 0.4 },
      }
      const view = JSON.stringify(renderCard(card, { ...boards, [scope]: filled }))
      expect(view).toMatch(/买票|忙|hi|读书 40%/)
      expect(
        renderCard(card, { ...boards, [scope === 'public' ? 'session' : 'public']: filled }),
      ).toBe(undefined)
    }
    expect(emptyBoard()).toEqual({ data: {}, cards: [] })
  },
)
