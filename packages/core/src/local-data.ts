import * as nip44 from 'nostr-tools/nip44'
import type { Identity } from './identity'

/** Local-only encryption with the unlocked account identity; never creates relay events. */
export function encryptLocalData(identity: Identity, text: string): string[] {
  const key = nip44.getConversationKey(identity.secretKey, identity.pubkey)
  // NIP-44 bounds plaintext bytes. Split by code point, not UTF-16 surrogate halves.
  const points = Array.from(text)
  const chunks: string[] = []
  for (let i = 0; i < points.length; i += 8000) chunks.push(nip44.encrypt(points.slice(i, i + 8000).join(''), key))
  return chunks
}

export function decryptLocalData(identity: Identity, chunks: string[]): string {
  const key = nip44.getConversationKey(identity.secretKey, identity.pubkey)
  return chunks.map((chunk) => nip44.decrypt(chunk, key)).join('')
}
