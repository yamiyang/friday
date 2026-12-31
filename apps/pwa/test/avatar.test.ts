import { expect, it } from 'vitest'
import * as avataaars from '@dicebear/avataaars'
import { createAvatar } from '@dicebear/core'
import { avatarUrl } from '../src/lib/avatar'

it('uses the official DiceBear avataaars renderer with the public random seed', () => {
  const seed = '234567890123456789'
  expect(avatarUrl(seed)).toBe(
    `data:image/svg+xml,${encodeURIComponent(createAvatar(avataaars, { seed }).toString())}`,
  )
})

it('generates a deterministic local SVG without embedding the key or external resources', () => {
  const pubkey = 'ab'.repeat(32)
  const url = avatarUrl(pubkey)
  const svg = decodeURIComponent(url.slice(url.indexOf(',') + 1))
  expect(svg).toContain('<svg')
  expect(svg).not.toContain(pubkey)
  expect(svg).not.toMatch(/(?:href=|<image|<script|<foreignObject|dicebear)/i)
  expect(avatarUrl(pubkey)).toBe(url)
  expect(avatarUrl('cd'.repeat(32))).not.toBe(url)
  expect(decodeURIComponent(avatarUrl('<script>alert(1)</script>'))).not.toContain('<script>')
})
