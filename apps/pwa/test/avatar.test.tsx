// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Avatar, avatarUrl } from '../src/components/Avatar'

afterEach(cleanup)

it('uses the official DiceBear avataaars renderer with the public random seed', async () => {
  const { createAvatar } = await import('@dicebear/core')
  const avataaars = await import('@dicebear/avataaars')
  const seed = '234567890123456789'
  expect(avatarUrl(seed)).toBe(`data:image/svg+xml,${encodeURIComponent(createAvatar(avataaars, { seed }).toString())}`)
})

describe('private local avatars', () => {
  it('generates a deterministic local SVG without embedding the public key or external resources', () => {
    const pubkey = 'ab'.repeat(32)
    const url = avatarUrl(pubkey)
    expect(url).toMatch(/^data:image\/svg\+xml[;,]/)
    const svg = decodeURIComponent(url.slice(url.indexOf(',') + 1))
    expect(svg).toContain('<svg')
    expect(svg).not.toContain(pubkey)
    expect(svg).not.toMatch(/(?:href=|<image|<script|<foreignObject|dicebear)/i)
    expect(avatarUrl(pubkey)).toBe(url)
    expect(avatarUrl('cd'.repeat(32))).not.toBe(url)
    expect(decodeURIComponent(avatarUrl('<script>alert(1)</script>'))).not.toContain('<script>')
  })

  it('keeps a blank avatar with its dimensions after an image fails', () => {
    const { container, rerender } = render(<Avatar seed="first" size={40} />)
    const wrapper = container.querySelector('.avatar') as HTMLElement
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    expect(wrapper.querySelector('img')).toBeNull()
    expect(wrapper.childElementCount).toBe(0)
    expect(wrapper.textContent).toBe('')
    expect(wrapper.getAttribute('aria-hidden')).toBe('true')
    expect(wrapper.style.width).toBe('40px')
    expect(wrapper.style.height).toBe('40px')

    rerender(<Avatar seed="first" size={56} />)
    expect(wrapper.querySelector('img')).toBeNull()
    expect(wrapper.style.width).toBe('56px')
    expect(wrapper.style.height).toBe('56px')
  })

  it('retries the local image when the public key changes after a failure', () => {
    const { container, rerender } = render(<Avatar seed="first" />)
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    expect(container.querySelector('img')).toBeNull()

    rerender(<Avatar seed="second" />)
    const recovered = container.querySelector('img') as HTMLImageElement
    expect(recovered).not.toBeNull()
    expect(recovered.getAttribute('src')).toBe(avatarUrl('second'))
    fireEvent.error(recovered)
    expect(container.querySelector('img')).toBeNull()

    rerender(<Avatar seed="first" />)
    expect(container.querySelector('img')?.getAttribute('src')).toBe(avatarUrl('first'))
  })

  it('keeps default and custom UI dimensions with only local image sources', () => {
    const { container, rerender } = render(<Avatar seed="first" />)
    const wrapper = container.querySelector('.avatar') as HTMLElement
    const image = container.querySelector('img') as HTMLImageElement
    expect(wrapper.style.width).toBe('32px')
    expect(wrapper.style.height).toBe('32px')
    expect(image.width).toBe(32)
    expect(image.height).toBe(32)
    expect(image.src).toMatch(/^data:image\/svg\+xml[;,]/)
    rerender(<Avatar seed="second" size={56} />)
    expect(wrapper.style.width).toBe('56px')
    expect(wrapper.style.height).toBe('56px')
    expect(image.width).toBe(56)
    expect(image.height).toBe(56)
    expect(image.getAttribute('src')).toBe(avatarUrl('second'))
  })
})
