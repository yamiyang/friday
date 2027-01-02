import { describe, expect, it } from 'vitest'
import { appColors } from '../src/theme'
import {
  SENDER_COLOR_COUNT,
  hashActor,
  senderPalette,
  sessionColors,
  showSenderFor,
} from '../src/lib/message-style'

function luminance(hex: string) {
  const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255)
  const linear = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  )
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

describe('sender palette', () => {
  it('has eight distinct pastel colors per scheme with readable text contrast', () => {
    for (const [scheme, fg] of [
      ['light', appColors.light.fg],
      ['dark', appColors.dark.fg],
    ] as const) {
      const palette = senderPalette(scheme)
      expect(palette).toHaveLength(SENDER_COLOR_COUNT)
      expect(new Set(palette).size).toBe(SENDER_COLOR_COUNT)
      for (const color of palette) {
        expect(color).toMatch(/^#[0-9a-f]{6}$/i)
        expect(contrast(color, fg)).toBeGreaterThanOrEqual(4.5)
      }
      expect(senderPalette(scheme)).toEqual(palette)
    }
    expect(senderPalette('light')).not.toEqual(senderPalette('dark'))
  })

  it('assigns deterministic distinct colors and resolves hash collisions', () => {
    const ids = ['self', 'owner', 'Friday', 'Ivy', 'self']
    const first = sessionColors(ids, 'light')
    expect(first.size).toBe(4)
    expect(sessionColors(ids, 'light')).toEqual(first)
    expect(new Set(first.values()).size).toBe(4)

    const groups = new Map<number, string[]>()
    for (let i = 0; i < 200; i++) {
      const id = `actor-${i}`
      const bucket = hashActor(id) % SENDER_COLOR_COUNT
      groups.set(bucket, [...(groups.get(bucket) ?? []), id])
      if ([...groups.values()].some((list) => list.length >= 2)) break
    }
    const collision = [...groups.values()].find((list) => list.length >= 2)!
    const colors = sessionColors(collision, 'dark')
    expect(colors.size).toBe(2)
    expect(new Set(colors.values()).size).toBe(2)

    const many = Array.from({ length: SENDER_COLOR_COUNT + 2 }, (_, i) => `many-${i}`)
    const reused = sessionColors(many, 'light')
    expect(reused.size).toBe(SENDER_COLOR_COUNT + 2)
    expect(new Set(reused.values()).size).toBe(SENDER_COLOR_COUNT)
  })
})

describe('sender labels', () => {
  it('shows labels only when more than one other actor is present', () => {
    expect(showSenderFor([])).toBe(false)
    expect(showSenderFor([{ id: 'self' }, { id: 'Friday' }])).toBe(false)
    expect(showSenderFor([{ id: 'self' }, { id: 'Friday' }, { id: 'owner' }])).toBe(false)
    expect(showSenderFor([{ id: 'self' }, { id: 'Friday' }, { id: 'Ivy' }])).toBe(true)
    expect(showSenderFor([{ id: 'Friday' }], [{ actorId: 'owner', role: 'observer' }, { actorId: 'Ivy', role: 'participant' }])).toBe(true)
    expect(showSenderFor([{ id: 'Friday' }], [{ actorId: 'owner', role: 'observer' }])).toBe(false)
    expect(showSenderFor([{ id: 'bot-a' }, { id: 'bot-b' }], [], ['bot-a', 'bot-b'])).toBe(false)
  })
})
