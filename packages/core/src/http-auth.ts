import { finalizeEvent } from 'nostr-tools/pure'
import type { Identity } from './identity'
/** NIP-98: only URL and ciphertext hash, never file metadata or decryption material. */
export function imageUploadAuth(identity: Identity, url: string, hash: string, now = Math.floor(Date.now() / 1000)): string {
  const u = new URL(url)
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.hash || u.pathname !== '/relay' || u.search !== '?cdn=' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid image upload endpoint')
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
  const event = finalizeEvent({ kind: 27235, content: '', created_at: now, tags: [['u', u.href], ['method', 'POST'], ['payload', hash], ['nonce', nonce]] }, identity.secretKey)
  return `Nostr ${btoa(JSON.stringify(event))}`
}
