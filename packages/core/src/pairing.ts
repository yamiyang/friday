import type { PairPart } from '@friday/schema'
import type { ChatMessage } from './message'

/** How long a freshly generated agent pairing code stays valid. */
export const PAIRING_TTL_SECONDS = 30 * 60

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** 80 random bits as `XXXX-XXXX-XXXX-XXXX` (RFC 4648 base32 alphabet, easy to read aloud). */
export function createPairingCode(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const bytes = random(10)
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  return out.match(/.{4}/g)!.join('-')
}

export function normalizePairingCode(code: string): string {
  const flat = code.toUpperCase().replace(/[^A-Z2-7]/g, '')
  return flat.match(/.{1,4}/g)?.join('-') ?? ''
}

/** A one-time code the owner generated for a new agent. */
export interface PendingPairing {
  code: string
  name: string
  platform: string
  /** Unix seconds. */
  createdAt: number
  expiresAt: number
}

export function pairClaim(message: ChatMessage): PairPart | undefined {
  return message.parts?.find((p): p is PairPart => p.type === 'pair')
}

/** Returns the pending entry a message claims, if the code matches and has not expired. */
export function matchPairing(pending: PendingPairing[], message: ChatMessage, now: number): PendingPairing | undefined {
  const claim = pairClaim(message)
  if (!claim) return undefined
  const code = normalizePairingCode(claim.code)
  return pending.find((p) => p.code === code && now <= p.expiresAt)
}
