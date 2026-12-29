import { expect, it } from 'vitest'
import { identityFromSecretKey } from '../src/identity'
import * as auth from '../src/http-auth'
import { verifyEvent } from 'nostr-tools/pure'
it('signs a fresh NIP-98 POST URL/body hash auth event, never includes image key or name', () => {
  expect((auth as any).imageUploadAuth).toBeTypeOf('function')
  const identity = identityFromSecretKey(new Uint8Array(32).fill(1))
  const header = auth.imageUploadAuth(identity, 'https://relay.test/relay?cdn=', 'a'.repeat(64), 123)
  const e = JSON.parse(Buffer.from(header.slice(6), 'base64').toString())
  expect(verifyEvent(e)).toBe(true)
  expect(e.kind).toBe(27235); expect(e.content).toBe(''); expect(e.created_at).toBe(123)
  expect(e.tags.slice(0,3)).toEqual([['u','https://relay.test/relay?cdn='],['method','POST'],['payload','a'.repeat(64)]])
  expect(auth.imageUploadAuth(identity, 'https://relay.test/relay?cdn=', 'a'.repeat(64), 123)).not.toBe(header)
})
