import { describe, expect, it } from 'vitest'
import { createGroup, groupFromSecretKey, groupInviteLink, parseGroupInvite } from '../src/group'
import { createIdentity, lockMnemonic, unlockMnemonic } from '../src/identity'

describe('group keys and invite links', () => {
  it('creates random groups and encodes secret keys', () => {
    const a = createGroup()
    const b = createGroup()
    expect(a.pubkey).toMatch(/^[0-9a-f]{64}$/)
    expect(a.nsec).toMatch(/^nsec1/)
    expect(a.pubkey).not.toBe(b.pubkey)
    expect(groupFromSecretKey(a.secretKey).pubkey).toBe(a.pubkey)
  })

  it('round-trips invite links (the secret lives in the fragment)', () => {
    const group = createGroup()
    const link = groupInviteLink('https://chat.example/', group, '周五夜跑团 🏃', ['wss://r1.example', 'wss://r2.example'])
    expect(link).toMatch(/^https:\/\/chat\.example\/#\/join\?/)
    const invite = parseGroupInvite(link)
    expect(invite).not.toBeNull()
    expect(invite!.group.pubkey).toBe(group.pubkey)
    expect(invite!.group.secretKey).toEqual(group.secretKey)
    expect(invite!.name).toBe('周五夜跑团 🏃')
    expect(invite!.relays).toEqual(['wss://r1.example', 'wss://r2.example'])
  })

  it('accepts fragments and query strings, caps the name and drops junk relays', () => {
    const group = createGroup()
    expect(parseGroupInvite(`#/join?k=${group.nsec}&n=${'x'.repeat(80)}&r=ftp://bad,wss://ok,`)).toMatchObject({
      group: { pubkey: group.pubkey },
      name: 'x'.repeat(64),
      relays: ['wss://ok'],
    })
    expect(parseGroupInvite(`#join?k=${group.nsec}`)!.group.pubkey).toBe(group.pubkey)
    expect(parseGroupInvite(`?k=${group.nsec}`)!.group.pubkey).toBe(group.pubkey)
  })

  it('rejects unusable invites', () => {
    expect(parseGroupInvite('https://chat.example/')).toBeNull()
    expect(parseGroupInvite('#/join?n=no-key')).toBeNull()
    expect(parseGroupInvite('#/join?k=npub1zzzz')).toBeNull()
    expect(parseGroupInvite('#/join?k=nsec1notvalid!!')).toBeNull()
  })
})

describe('mnemonic backup encryption', () => {
  it('locks and unlocks the recovery phrase (NIP-49)', () => {
    const { identity, mnemonic } = createIdentity()
    const locked = lockMnemonic(mnemonic, 'correct horse', 4)
    expect(locked.startsWith('ncryptsec1')).toBe(true)
    expect(unlockMnemonic(locked, 'correct horse')).toBe(mnemonic)
    expect(() => unlockMnemonic(locked, 'wrong')).toThrowError(expect.objectContaining({ code: 'invalid_passphrase' }))
    // the encrypted blob never contains the words
    expect(locked).not.toContain(mnemonic.split(' ')[0]!)
    void identity
  })
})
