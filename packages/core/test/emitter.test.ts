import { describe, expect, it, vi } from 'vitest'
import { Emitter } from '../src'

describe('Emitter', () => {
  it('delivers, unsubscribes and tolerates unknown events', () => {
    const emitter = new Emitter<{ a: [number]; b: [] }>()
    const fn = vi.fn()
    const off = emitter.on('a', fn)
    emitter.on('a', fn)
    emitter.emit('a', 1)
    expect(fn).toHaveBeenCalledTimes(1)
    off()
    emitter.emit('a', 2)
    expect(fn).toHaveBeenCalledTimes(1)
    emitter.emit('b')
  })
})
