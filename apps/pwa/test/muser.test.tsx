// @vitest-environment jsdom
import { StrictMode } from 'react'
import { render, fireEvent, screen } from '@testing-library/react'
import { it, expect, vi } from 'vitest'
import { Muser } from 'muser'
import { scene } from '../src/muser/scene'
import { drawInvite } from '../src/muser/invite'
import QRCode from 'qrcode'

it('retains state across props, commits native events synchronously and releases each root', () => {
  const destroy = vi.spyOn(Muser.prototype, 'destroy')
  let late!: () => void
  const Panel = scene<{ title: string }, { open: boolean }>(
    () => ({ open: false }),
    ({ title }, { open }, patch) => {
      late = () => patch({ open: false })
      return (
        <button onClick={() => patch({ open: !open })}>
          {title}
          {open ? ' open' : ' closed'}
        </button>
      )
    },
  )
  const el = (title: string) => (
    <StrictMode>
      <Panel title={title} />
    </StrictMode>
  )
  const view = render(el('one'))
  const button = screen.getByText('one closed')
  fireEvent.click(button)
  expect(button.textContent).toBe('one open')
  view.rerender(el('two'))
  expect(screen.getByText('two open')).toBe(button)
  view.unmount()
  expect(destroy).toHaveBeenCalledTimes(2)
  expect(late).not.toThrow()
  destroy.mockRestore()
})

it('rasterizes a scannable invitation at the original fixed size independent of screen density', () => {
  const link = 'https://chat.example/#/add?u=fixture'
  const { size, data } = QRCode.create(link).modules
  const canvas = document.createElement('canvas')
  const pixels = new Uint8ClampedArray(380 * 380 * 4)
  const g = { createImageData: vi.fn(() => ({ data: pixels })), putImageData: vi.fn() }
  vi.spyOn(canvas, 'getContext').mockReturnValue(g as unknown as CanvasRenderingContext2D)
  vi.spyOn(canvas, 'toDataURL').mockReturnValue('data:image/png;base64,AA')
  expect(drawInvite(link, canvas)).toBe('data:image/png;base64,AA')
  expect([canvas.width, canvas.height]).toEqual([380, 380])
  expect(g.putImageData).toHaveBeenCalledOnce()
  expect([...pixels.slice(0, 4)]).toEqual([255, 255, 255, 255])
  const center = (n: number) => Math.floor(((n + 2.5) * 380) / (size + 4))
  expect(
    data.every(
      (bit, i) =>
        pixels[(center(Math.floor(i / size)) * 380 + center(i % size)) * 4] === (bit ? 0 : 255),
    ),
  ).toBe(true)
})
it('keeps the link usable when no drawing context is available', () => {
  const canvas = document.createElement('canvas')
  vi.spyOn(canvas, 'getContext').mockReturnValue(null)
  expect(drawInvite('https://chat.example/', canvas)).toBe('')
})
