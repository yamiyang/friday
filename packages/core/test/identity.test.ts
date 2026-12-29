import { bytesToHex } from '@noble/hashes/utils.js'
import * as nip19 from 'nostr-tools/nip19'
import { describe, expect, it } from 'vitest'
import {
  chatInviteLink,
  createIdentity,
  FridayError,
  identityFromMnemonic,
  identityFromSecretKey,
  importIdentity,
  lockIdentity,
  npubOf,
  parseChatInvite,
  parsePubkey,
  profileLink,
  shortKey,
  unlockIdentity,
} from '../src'

describe('identity', () => {
  const { identity, mnemonic } = createIdentity()

  it('creates a mnemonic-backed identity', () => {
    expect(mnemonic.split(' ')).toHaveLength(12)
    expect(identity.pubkey).toMatch(/^[0-9a-f]{64}$/)
    expect(identity.npub.startsWith('npub1')).toBe(true)
    expect(identity.nsec.startsWith('nsec1')).toBe(true)
  })

  it('restores from mnemonic with sloppy formatting', () => {
    const sloppy = `  ${mnemonic.toUpperCase().split(' ').join('   ')}  `
    expect(identityFromMnemonic(sloppy).pubkey).toBe(identity.pubkey)
  })

  it('rejects invalid mnemonic', () => {
    expect(() => identityFromMnemonic('hello world')).toThrowError(
      expect.objectContaining({ code: 'invalid_mnemonic' }),
    )
  })

  it('imports nsec, hex and mnemonic', () => {
    expect(importIdentity(identity.nsec).pubkey).toBe(identity.pubkey)
    expect(importIdentity(bytesToHex(identity.secretKey).toUpperCase()).pubkey).toBe(identity.pubkey)
    expect(importIdentity(mnemonic).pubkey).toBe(identity.pubkey)
  })

  it('rejects bad keys', () => {
    expect(() => importIdentity('nsec1notvalid')).toThrowError(expect.objectContaining({ code: 'invalid_key' }))
    expect(() => importIdentity('0'.repeat(64))).toThrowError(FridayError)
    expect(() => identityFromSecretKey(new Uint8Array(32))).toThrowError(
      expect.objectContaining({ code: 'invalid_key', name: 'FridayError' }),
    )
  })

  it('locks and unlocks with a passphrase (NIP-49)', () => {
    const locked = lockIdentity(identity, 'correct horse', 4)
    expect(locked.startsWith('ncryptsec1')).toBe(true)
    expect(unlockIdentity(locked, 'correct horse').pubkey).toBe(identity.pubkey)
    expect(() => unlockIdentity(locked, 'wrong')).toThrowError(expect.objectContaining({ code: 'invalid_passphrase' }))
  })
})

describe('parsePubkey', () => {
  const { identity } = createIdentity()

  it('parses hex, npub and nprofile', () => {
    expect(parsePubkey(identity.pubkey.toUpperCase())).toEqual({ pubkey: identity.pubkey, relays: [] })
    expect(parsePubkey(identity.npub)).toEqual({ pubkey: identity.pubkey, relays: [] })
    const link = profileLink(identity.pubkey, ['wss://relay.example'])
    expect(parsePubkey(link)).toEqual({ pubkey: identity.pubkey, relays: ['wss://relay.example'] })
    expect(parsePubkey(profileLink(identity.pubkey, []))).toEqual({ pubkey: identity.pubkey, relays: [] })
  })

  it('extracts from URIs and links', () => {
    expect(parsePubkey(`nostr:${identity.npub}`).pubkey).toBe(identity.pubkey)
    expect(parsePubkey(`https://friday.app/i/${profileLink(identity.pubkey, [])}`).pubkey).toBe(identity.pubkey)
  })

  it('rejects junk', () => {
    expect(() => parsePubkey('alice')).toThrowError(expect.objectContaining({ code: 'invalid_pubkey' }))
    expect(() => parsePubkey('npub1qqqqqqqq')).toThrowError(expect.objectContaining({ code: 'invalid_pubkey' }))
  })

  it('formats keys', () => {
    expect(npubOf(identity.pubkey)).toBe(identity.npub)
    expect(nip19.decode(profileLink(identity.pubkey, [])).type).toBe('nprofile')
    expect(shortKey(identity.pubkey)).toBe(`${identity.npub.slice(0, 10)}…${identity.npub.slice(-4)}`)
  })
})

describe('chat invite links', () => {
  const { identity } = createIdentity()

  it('round-trips the inviter id, relays and name from a single link', () => {
    const link = chatInviteLink('https://chat.example/', identity.pubkey, '阿明', ['wss://r1.example', 'wss://r2.example'])
    expect(link).toMatch(/^https:\/\/chat\.example\/#\/add\?u=nprofile1/)
    const invite = parseChatInvite(link)
    expect(invite).not.toBeNull()
    expect(invite!.inviter.pubkey).toBe(identity.pubkey)
    expect(invite!.inviter.relays).toEqual(['wss://r1.example', 'wss://r2.example'])
    expect(invite!.name).toBe('阿明')
  })

  it('accepts fragments and query strings, caps the name and tolerates no name/relays', () => {
    expect(parseChatInvite(`#/add?u=${profileLink(identity.pubkey, [])}&n=${'x'.repeat(80)}`)).toMatchObject({
      inviter: { pubkey: identity.pubkey },
      name: 'x'.repeat(64),
    })
    expect(parseChatInvite(`#add?u=${profileLink(identity.pubkey, [])}`)!.name).toBe('')
    expect(parseChatInvite(`?u=${profileLink(identity.pubkey, [])}`)!.inviter.pubkey).toBe(identity.pubkey)
  })

  it('rejects unusable links without clashing with group invites', () => {
    expect(parseChatInvite('https://chat.example/')).toBeNull()
    expect(parseChatInvite('#/join?k=nsec1zzzz')).toBeNull()
    expect(parseChatInvite('#/add?n=no-key')).toBeNull()
    expect(parseChatInvite('#/add?u=nprofile1notvalid!!')).toBeNull()
  })
})
