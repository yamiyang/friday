import { describe, expect, it, vi } from 'vitest'
import {
  decryptImage,
  encryptImage,
  estimateImageHeight,
  hasImageMagic,
  imageMagic,
  imageParts,
} from '../src/lib/images'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8])
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50])
const part = {
  type: 'x-image' as const,
  id: '11111111-1111-4111-8111-111111111111',
  key: 'a'.repeat(43),
  iv: 'b'.repeat(16),
  mime: 'image/png' as const,
  width: 10,
  height: 20,
}

describe('client image helpers', () => {
  it('validates and reports magic bytes for supported formats', () => {
    expect(imageMagic('image/png', png)).toBe('89504e470d0a1a0a')
    expect(imageMagic('image/jpeg', jpeg)).toBe('ffd8ff')
    expect(imageMagic('image/webp', webp)).toBe('524946460102030457454250')
    expect(hasImageMagic('image/png', png)).toBe(true)
    expect(hasImageMagic('image/jpeg', jpeg)).toBe(true)
    expect(hasImageMagic('image/webp', webp)).toBe(true)
    expect(hasImageMagic('image/png', jpeg)).toBe(false)
    expect(hasImageMagic('image/jpeg', png)).toBe(false)
    expect(hasImageMagic('image/webp', png)).toBe(false)
    expect(hasImageMagic('image/webp', webp.subarray(0, 8))).toBe(false)
    expect(() => imageMagic('image/png', png.subarray(0, 4))).toThrow('INVALID_IMAGE')
    expect(() => imageMagic('image/jpeg', png.subarray(0, 2))).toThrow('INVALID_IMAGE')
    expect(() => imageMagic('image/webp', webp.subarray(0, 4))).toThrow('INVALID_IMAGE')
  })

  it('encrypts and decrypts image bytes with AES-GCM', async () => {
    const encrypted = await encryptImage(png, 'image/png', 10, 20)
    expect(encrypted).toMatchObject({ mime: 'image/png', width: 10, height: 20, magic: '89504e470d0a1a0a' })
    expect(encrypted.key).toHaveLength(43)
    expect(encrypted.iv).toHaveLength(16)
    expect(encrypted.ciphertext).not.toEqual(png)
    expect(await decryptImage(encrypted, encrypted.ciphertext)).toEqual(png)
    await expect(
      decryptImage({ key: 'c'.repeat(43), iv: 'd'.repeat(16) }, encrypted.ciphertext),
    ).rejects.toThrow()
  })

  it('keeps valid image parts and estimates their heights', () => {
    expect(imageParts()).toEqual([])
    expect(imageParts([{ type: 'status', state: 'done' }, part])).toEqual([part])
    expect(estimateImageHeight()).toBe(0)
    expect(estimateImageHeight([{ type: 'status', state: 'done' }])).toBe(0)
    expect(estimateImageHeight([part])).toBe(288)
    expect(
      estimateImageHeight([
        { ...part, id: '22222222-2222-4222-8222-222222222222', width: 1, height: 100 },
        { ...part, id: '33333333-3333-4333-8333-333333333333', width: 4000, height: 100 },
      ]),
    ).toBe(280 + 8 + 80 + 8)
  })
})
