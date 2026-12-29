import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '../src/message'
import { createPairingCode, matchPairing, normalizePairingCode, pairClaim, type PendingPairing } from '../src/pairing'

const message = (parts?: ChatMessage['parts']): ChatMessage => ({
  id: 'm',
  conversationId: 'c',
  author: 'a',
  participants: ['a', 'b'],
  createdAt: 1,
  text: 'x',
  ...(parts && { parts }),
})

describe('pairing codes', () => {
  it('encodes 80 random bits as four base32 groups', () => {
    expect(createPairingCode(() => new Uint8Array(10))).toBe('AAAA-AAAA-AAAA-AAAA')
    expect(createPairingCode(() => new Uint8Array(10).fill(255))).toBe('7777-7777-7777-7777')
    expect(createPairingCode()).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/)
    expect(createPairingCode()).not.toBe(createPairingCode())
  })

  it('normalizes user input', () => {
    expect(normalizePairingCode(' abcd efgh-ijkl_mnop ')).toBe('ABCD-EFGH-IJKL-MNOP')
    expect(normalizePairingCode('---')).toBe('')
  })

  it('matches unexpired claims only', () => {
    const pending: PendingPairing[] = [
      { code: 'ABCD-EFGH-IJKL-MNOP', name: 'Bot', platform: 'openclaw', createdAt: 0, expiresAt: 100 },
    ]
    const claim = message([{ type: 'pair', code: 'abcdefghijklmnop'.toUpperCase(), name: 'Bot', platform: 'openclaw' }])
    expect(pairClaim(claim)?.name).toBe('Bot')
    expect(matchPairing(pending, claim, 50)?.name).toBe('Bot')
    expect(matchPairing(pending, claim, 101)).toBeUndefined()
    expect(matchPairing(pending, message(), 50)).toBeUndefined()
    expect(pairClaim(message([{ type: 'status', state: 'done' }]))).toBeUndefined()
  })
})
