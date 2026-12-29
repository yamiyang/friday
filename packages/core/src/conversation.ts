import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'

export const CONVERSATION_ID = /^[0-9a-f]{32}$/

export function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort()
}

/** Deterministic id for a set of participants (order-insensitive). */
export function conversationId(participants: string[]): string {
  return bytesToHex(sha256(utf8ToBytes(uniqueSorted(participants).join(',')))).slice(0, 32)
}
