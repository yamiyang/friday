import { FRIDAY_TAG, KIND_CHAT, KIND_GIFT_WRAP, KIND_SEAL } from '@friday/schema'
import * as nip44 from 'nostr-tools/nip44'
import { createRumor, createSeal, createWrap } from 'nostr-tools/nip59'
import { finalizeEvent, generateSecretKey, type NostrEvent } from 'nostr-tools/pure'
import { describe, expect, it } from 'vitest'
import {
  buildRumor,
  compareMessages,
  conversationId,
  createIdentity,
  groupFromSecretKey,
  MAX_WRAP_CONTENT,
  openWrap,
  openWrapAs,
  type Rumor,
  rumorToMessage,
  sealGroupMessage,
  sealMessage,
} from '../src'
import { makeMessage } from './store-contract'

const alice = createIdentity().identity
const bob = createIdentity().identity
const carol = createIdentity().identity

describe('conversationId', () => {
  it('is order-insensitive and deduped', () => {
    const id = conversationId([alice.pubkey, bob.pubkey])
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(conversationId([bob.pubkey, alice.pubkey, bob.pubkey])).toBe(id)
    expect(conversationId([alice.pubkey, carol.pubkey])).not.toBe(id)
  })
})

describe('rumor', () => {
  it('builds and parses with reply and parts', () => {
    const parts = [{ type: 'status' as const, state: 'done' as const }]
    const unsigned = buildRumor(alice.pubkey, [bob.pubkey], { text: 'hi', parts }, { createdAt: 100, replyTo: 'f'.repeat(64) })
    expect(unsigned.tags).toEqual([
      ['p', bob.pubkey],
      ['e', 'f'.repeat(64), '', 'reply'],
      [FRIDAY_TAG, expect.any(String)],
    ])
    const message = rumorToMessage({ ...unsigned, id: 'r1' })
    expect(message).toEqual({
      id: 'r1',
      conversationId: conversationId([alice.pubkey, bob.pubkey]),
      author: alice.pubkey,
      participants: [alice.pubkey, bob.pubkey].sort(),
      createdAt: 100,
      text: 'hi',
      parts,
      replyTo: 'f'.repeat(64),
    })
  })

  it('omits optional fields and ignores junk tags', () => {
    const rumor: Rumor = {
      id: 'r2',
      kind: KIND_CHAT,
      pubkey: alice.pubkey,
      created_at: 1,
      content: 'x',
      tags: [['p', 'not-hex'], ['p'], ['p', bob.pubkey], [FRIDAY_TAG, '{bad']],
    }
    const message = rumorToMessage(rumor)
    expect(message).not.toHaveProperty('parts')
    expect(message).not.toHaveProperty('replyTo')
    expect(message?.participants).toEqual([alice.pubkey, bob.pubkey].sort())
  })

  it('rejects other kinds', () => {
    expect(rumorToMessage({ id: 'x', kind: 1, pubkey: alice.pubkey, created_at: 1, content: '', tags: [] })).toBeNull()
  })

  it('compares by time then id', () => {
    const a = makeMessage({ id: 'a', createdAt: 1 })
    const b = makeMessage({ id: 'b', createdAt: 1 })
    const c = makeMessage({ id: 'a', createdAt: 2 })
    expect(compareMessages(a, b)).toBe(-1)
    expect(compareMessages(b, a)).toBe(1)
    expect(compareMessages(a, { ...a })).toBe(0)
    expect(compareMessages(c, a)).toBeGreaterThan(0)
  })
})

describe('seal / open', () => {
  it('round-trips to every participant', () => {
    const { message, wraps } = sealMessage(alice, [bob.pubkey, carol.pubkey, bob.pubkey, alice.pubkey], { text: '**hi**' }, {
      createdAt: 500,
    })
    expect(wraps.map((w) => w.recipient)).toEqual([bob.pubkey, carol.pubkey, alice.pubkey])
    for (const wrap of wraps) {
      expect(wrap.event.kind).toBe(KIND_GIFT_WRAP)
      expect(wrap.event.pubkey).not.toBe(alice.pubkey)
    }
    expect(openWrap(bob, wraps[0]!.event)).toEqual(message)
    expect(openWrap(carol, wraps[1]!.event)).toEqual(message)
    expect(openWrap(alice, wraps[2]!.event)).toEqual(message)
    expect(openWrap(carol, wraps[0]!.event)).toBeNull()
  })

  it('validates input', () => {
    expect(() => sealMessage(alice, [bob.pubkey], { text: '' }, { createdAt: 1 })).toThrowError(
      expect.objectContaining({ code: 'invalid_message' }),
    )
    expect(() => sealMessage(alice, [alice.pubkey], { text: 'x' }, { createdAt: 1 })).toThrowError(
      expect.objectContaining({ code: 'no_recipients' }),
    )
  })

  it('seals group messages to the shared key, with the author verifiable', () => {
    const group = groupFromSecretKey(generateSecretKey())
    const { message, wraps } = sealGroupMessage(alice, group.pubkey, 'Alice', { text: 'hi' }, { createdAt: 600 })
    expect(message).toMatchObject({
      conversationId: group.pubkey,
      group: group.pubkey,
      author: alice.pubkey,
      senderName: 'Alice',
      participants: [alice.pubkey, group.pubkey].sort(),
    })
    expect(wraps).toHaveLength(1)
    // the group key opens it; a random member identity does not
    expect(openWrapAs([{ ...group, group: group.pubkey }], wraps[0]!.event)).toEqual(message)
    expect(openWrapAs([bob, carol], wraps[0]!.event)).toBeNull()
    // invalid input is rejected, including using your own identity as the group
    expect(() => sealGroupMessage(alice, group.pubkey, 'Alice', { text: '' }, { createdAt: 1 })).toThrowError(
      expect.objectContaining({ code: 'invalid_message' }),
    )
    expect(() => sealGroupMessage(alice, alice.pubkey, 'Alice', { text: 'x' }, { createdAt: 1 })).toThrowError(
      expect.objectContaining({ code: 'invalid_key' }),
    )
  })

  const wrapRumor = (rumor: Rumor, sealKey: Uint8Array, to = bob.pubkey) => createWrap(createSeal(rumor, sealKey, to), to)
  const chatRumor = (author = alice, tags = [['p', bob.pubkey]]) =>
    createRumor({ kind: KIND_CHAT, content: 'x', tags, created_at: 1 }, author.secretKey) as Rumor

  it('rejects group labels on messages decrypted with a personal identity', () => {
    const group = groupFromSecretKey(generateSecretKey())
    const rumor = chatRumor(alice, [['p', bob.pubkey], ['p', group.pubkey], ['group', group.pubkey]])
    const wrap = wrapRumor(rumor, alice.secretKey)
    expect(openWrap(bob, wrap)).toBeNull()
    expect(openWrapAs([bob, { ...group, group: group.pubkey }], wrap)).toBeNull()
  })

  it('rejects a group label naming a different group than the decryption key', () => {
    const group = groupFromSecretKey(generateSecretKey())
    const other = groupFromSecretKey(generateSecretKey())
    const rumor = chatRumor(alice, [['p', group.pubkey], ['p', other.pubkey], ['group', other.pubkey]])
    const wrap = wrapRumor(rumor, alice.secretKey, group.pubkey)
    expect(openWrapAs([{ ...group, group: group.pubkey }, { ...other, group: other.pubkey }], wrap)).toBeNull()
  })

  it('rejects unlabeled messages opened with an explicitly designated group key', () => {
    const group = groupFromSecretKey(generateSecretKey())
    const wrap = wrapRumor(chatRumor(alice, [['p', group.pubkey]]), alice.secretKey, group.pubkey)
    expect(openWrapAs([{ ...group, group: group.pubkey }], wrap)).toBeNull()
  })

  it('rejects group rumors without the corresponding group participant', () => {
    const group = groupFromSecretKey(generateSecretKey())
    const rumor = chatRumor(alice, [['p', bob.pubkey], ['group', group.pubkey]])
    expect(rumorToMessage(rumor)).toBeNull()
  })

  it('rejects malformed or forged wraps', () => {
    const good = wrapRumor(chatRumor(), alice.secretKey)
    expect(openWrap(bob, good)).not.toBeNull()

    expect(openWrap(bob, { ...good, kind: 1 })).toBeNull()
    expect(openWrap(bob, { ...good, content: 'x'.repeat(MAX_WRAP_CONTENT + 1) })).toBeNull()
    expect(openWrap(bob, { ...(JSON.parse(JSON.stringify(good)) as NostrEvent), sig: '0'.repeat(128) })).toBeNull()

    // sender impersonation: carol seals a rumor claiming to be from alice
    expect(openWrap(bob, wrapRumor(chatRumor(), carol.secretKey))).toBeNull()

    // tampered rumor id
    expect(openWrap(bob, wrapRumor({ ...chatRumor(), id: 'f'.repeat(64) }, alice.secretKey))).toBeNull()

    // not a chat rumor
    const reaction = createRumor({ kind: 7, content: '+', tags: [['p', bob.pubkey]] }, alice.secretKey) as Rumor
    expect(openWrap(bob, wrapRumor(reaction, alice.secretKey))).toBeNull()

    // bob is not a participant
    expect(openWrap(bob, wrapRumor(chatRumor(alice, [['p', carol.pubkey]]), alice.secretKey))).toBeNull()

    // garbage ciphertext
    const junk = finalizeEvent({ kind: KIND_GIFT_WRAP, content: 'nope', tags: [['p', bob.pubkey]], created_at: 1 }, generateSecretKey())
    expect(openWrap(bob, junk)).toBeNull()
  })

  it('rejects seals with wrong kind or bad signature', () => {
    const rumor = chatRumor()
    const seal = createSeal(rumor, alice.secretKey, bob.pubkey)
    const wrapSeal = (s: NostrEvent) => {
      const key = generateSecretKey()
      const content = nip44.encrypt(JSON.stringify(s), nip44.getConversationKey(key, bob.pubkey))
      return finalizeEvent({ kind: KIND_GIFT_WRAP, content, tags: [['p', bob.pubkey]], created_at: 1 }, key)
    }
    expect(openWrap(bob, wrapSeal(seal))).not.toBeNull()
    const wrongKind = finalizeEvent({ kind: 1, content: seal.content, tags: [], created_at: 1 }, alice.secretKey)
    expect(openWrap(bob, wrapSeal(wrongKind))).toBeNull()
    expect(openWrap(bob, wrapSeal({ ...seal, sig: '0'.repeat(128) }))).toBeNull()
    expect(seal.kind).toBe(KIND_SEAL)
  })
})
