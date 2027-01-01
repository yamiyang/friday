import { describe, expect, it } from 'vitest'
import {
  decodeFridayTag,
  encodeFridayTag,
  isAddressableKind,
  isEphemeralKind,
  isReplaceableKind,
  MAX_PARTS_BYTES,
  ImagePartSchema,
  type ImagePart,
  parseMessageContent,
  parseProfile,
  parseUi,
  UI_MAX_DEPTH,
  UI_MAX_NODES,
  type UiNode,
} from '../src'

describe('kinds', () => {
  it('classifies kinds', () => {
    expect(isEphemeralKind(20001)).toBe(true)
    expect(isEphemeralKind(1059)).toBe(false)
    expect(isEphemeralKind(30000)).toBe(false)
    expect(isReplaceableKind(0)).toBe(true)
    expect(isReplaceableKind(3)).toBe(true)
    expect(isReplaceableKind(10002)).toBe(true)
    expect(isReplaceableKind(20000)).toBe(false)
    expect(isReplaceableKind(1)).toBe(false)
    expect(isAddressableKind(30078)).toBe(true)
    expect(isAddressableKind(40000)).toBe(false)
    expect(isAddressableKind(1)).toBe(false)
  })
})

describe('ui', () => {
  const nest = (depth: number): UiNode =>
    depth <= 1 ? { type: 'text', text: 'leaf' } : { type: 'column', children: [nest(depth - 1)] }

  it('accepts a valid tree', () => {
    const ui: UiNode = {
      type: 'row',
      children: [
        { type: 'badge', text: '焦虑', tone: 'warning' },
        { type: 'progress', value: 0.72, label: 'score' },
        { type: 'markdown', text: '**hi**' },
        { type: 'button', label: 'OK', action: 'plugin:ack' },
        { type: 'column', children: [{ type: 'text', text: 'x' }] },
      ],
    }
    expect(parseUi(ui)).toEqual({ ok: true, ui })
  })

  it('rejects invalid shapes', () => {
    expect(parseUi({ type: 'script', src: 'x' }).ok).toBe(false)
    expect(parseUi({ type: 'button', label: 'x', action: 'Bad Action' }).ok).toBe(false)
    expect(parseUi({ type: 'progress', value: 2 }).ok).toBe(false)
  })

  it('enforces depth', () => {
    expect(parseUi(nest(UI_MAX_DEPTH)).ok).toBe(true)
    const res = parseUi(nest(UI_MAX_DEPTH + 1))
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining('too deep') })
  })

  it('enforces node count', () => {
    const wide = (n: number): UiNode => ({
      type: 'column',
      children: Array.from({ length: n }, () => ({ type: 'text', text: 'x' })),
    })
    const big: UiNode = { type: 'column', children: Array.from({ length: 8 }, () => wide(30)) }
    expect(parseUi(big)).toMatchObject({ ok: false, error: expect.stringContaining('too large') })
    expect(UI_MAX_NODES).toBeLessThan(8 * 31 + 1)
  })
})

describe('message content', () => {
  it('accepts text and parts', () => {
    const res = parseMessageContent({
      text: 'hello **world**',
      parts: [
        { type: 'card', ui: { type: 'text', text: 'hi' } },
        { type: 'status', state: 'running', detail: 'searching' },
        { type: 'x-vote@poll.plugin', data: { options: ['a', 'b'] } },
      ],
    })
    expect(res.ok).toBe(true)
  })

  it('accepts parts-only message', () => {
    expect(parseMessageContent({ text: '', parts: [{ type: 'status', state: 'done' }] }).ok).toBe(true)
  })

  it('rejects empty message', () => {
    expect(parseMessageContent({ text: '   ' })).toEqual({ ok: false, error: 'empty message' })
    expect(parseMessageContent({ text: '', parts: [] })).toEqual({ ok: false, error: 'empty message' })
  })

  it('rejects bad shapes', () => {
    expect(parseMessageContent({ text: 1 }).ok).toBe(false)
    expect(parseMessageContent({ text: 'x', parts: [{ type: 'BAD', data: 1 }] }).ok).toBe(false)
  })

  it('rejects card exceeding ui limits', () => {
    let ui: UiNode = { type: 'text', text: 'x' }
    for (let i = 0; i < UI_MAX_DEPTH; i++) ui = { type: 'row', children: [ui] }
    const res = parseMessageContent({ text: 'x', parts: [{ type: 'card', ui }] })
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining('too deep') })
  })

  it('validates encrypted image parts and keeps them through the wire tag', () => {
    const image: ImagePart = {
      type: 'x-image',
      id: '11111111-1111-4111-8111-111111111111',
      key: 'a'.repeat(43),
      iv: 'b'.repeat(16),
      mime: 'image/webp',
      width: 640,
      height: 480,
    }
    expect(ImagePartSchema.parse(image)).toEqual(image)
    expect(parseMessageContent({ text: '', parts: [image] }).ok).toBe(true)
    expect(parseMessageContent({ text: '[图片]', parts: [image] }).ok).toBe(true)
    expect(decodeFridayTag(encodeFridayTag([image]))).toEqual([image])
    for (const bad of [
      { ...image, type: 'x-image', data: {} },
      { ...image, id: 'not-a-uuid' },
      { ...image, key: 'short' },
      { ...image, iv: 'short' },
      { ...image, mime: 'image/gif' },
      { ...image, width: 0 },
      { ...image, height: 8193 },
      { ...image, extra: true },
    ])
      expect(parseMessageContent({ text: '[图片]', parts: [bad] }).ok).toBe(false)
    expect(parseMessageContent({ text: 'x', parts: [{ type: 'x-image', data: {} }] }).ok).toBe(false)
    expect(parseMessageContent({ text: 'x', parts: [{ type: 'x-other', data: {} }] }).ok).toBe(true)
  })
  it('rejects oversized parts', () => {
    const res = parseMessageContent({ text: 'x', parts: [{ type: 'x-blob', data: 'a'.repeat(MAX_PARTS_BYTES) }] })
    expect(res).toEqual({ ok: false, error: 'parts too large' })
  })
})

describe('friday tag', () => {
  const parts = [{ type: 'status' as const, state: 'done' as const }]

  it('round-trips', () => {
    expect(decodeFridayTag(encodeFridayTag(parts))).toEqual(parts)
  })

  it('tolerates bad input', () => {
    expect(decodeFridayTag(undefined)).toBeUndefined()
    expect(decodeFridayTag('{not json')).toBeUndefined()
    expect(decodeFridayTag(JSON.stringify({ v: 99, parts }))).toBeUndefined()
    expect(decodeFridayTag(JSON.stringify({ v: 1, parts: [{ type: 'nope' }] }))).toBeUndefined()
    expect(decodeFridayTag('x'.repeat(MAX_PARTS_BYTES + 100))).toBeUndefined()
  })
})

describe('profile', () => {
  it('parses valid profile', () => {
    expect(parseProfile(JSON.stringify({ name: 'Alice', bot: true, extra: 1 }))).toEqual({ name: 'Alice', bot: true, extra: 1 })
  })

  it('falls back to empty profile', () => {
    expect(parseProfile('nope')).toEqual({})
    expect(parseProfile(JSON.stringify({ picture: 'javascript:alert(1)' }))).toEqual({})
  })
})
