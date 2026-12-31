import { generateSecretKey } from 'nostr-tools/pure'
import { describe, expect, it } from 'vitest'
import {
  consentAnswer,
  consentRequest,
  identityFromSecretKey,
  openWrap,
  readAnswer,
  readConsent,
  readRequest,
  sealMessage,
  signConsent,
  verifyConsent,
} from '../src/index'
import type { MessageContent } from '@friday/schema'

const owner = identityFromSecretKey(generateSecretKey())
const being = identityFromSecretKey(generateSecretKey())
const consent = {
  type: 'friday-body-consent@1',
  id: 'request-1',
  bodyId: 'local',
  grantId: 'grant-1',
  tenant: 'local',
  workspace: 'self',
  principal: 'River',
  session: 'session-1',
  action: { name: 'fs.write', args: { path: 'notes.md', content: 'hello' } },
  expiresAt: 5000,
}
const challenge = JSON.stringify(consent)
const altered = (change: object) => JSON.stringify({ ...consent, ...change })

describe('body consent', () => {
  it('signs one exact challenge for one identity', () => {
    const signature = signConsent(owner, challenge)
    expect(signature).toMatch(/^[0-9a-f]{128}$/)
    expect(verifyConsent(owner.pubkey, challenge, signature)).toBe(true)
    expect(verifyConsent(owner.pubkey, altered({ id: 'request-2' }), signature)).toBe(false)
    expect(verifyConsent(being.pubkey, challenge, signature)).toBe(false)
    expect(verifyConsent('nobody', challenge, signature)).toBe(false)
    expect(verifyConsent(owner.pubkey, challenge, 'forged')).toBe(false)
  })

  it('reads every field that the owner must see', () => {
    const { type: _, ...details } = consent
    expect(readConsent(challenge)).toEqual(details)
  })

  it.each([
    ['another kind of text', altered({ type: 'friday-body-consent@2' })],
    ['a hidden field', altered({ note: 'also delete everything' })],
    ['a missing field', altered({ principal: undefined })],
    ['a field of the wrong type', altered({ principal: 7 })],
    ['a missing action', altered({ action: undefined })],
    ['a hidden action field', altered({ action: { ...consent.action, more: '1' } })],
    ['an argument that is not text', altered({ action: { name: 'fs.write', args: { path: 7 } } })],
    ['arguments that are not named', altered({ action: { name: 'fs.write', args: ['x'] } })],
    ['no arguments', altered({ action: { name: 'fs.write', args: null } })],
    ['an invalid time', altered({ expiresAt: 1.5 })],
    ['spare whitespace', challenge + ' '],
    ['a duplicate key', challenge.replace('{', '{"id":"other",')],
    ['no JSON', 'yes'],
    ['an empty value', 'null'],
  ])('refuses %s', (_, text) => {
    expect(readConsent(text)).toBeUndefined()
  })

  // Send through the real encryption, so both ends read what the other wrote.
  const deliver = (content: MessageContent, from = being, to = owner) => {
    const { wraps } = sealMessage(from, [to.pubkey], content, { createdAt: 1 })
    return openWrap(to, wraps[0]!.event)!
  }

  it('carries a request and its answer in ordinary encrypted messages', () => {
    const request = deliver(consentRequest(challenge, [being.pubkey]))
    expect(readRequest(request)).toEqual({ challenge, path: [being.pubkey] })
    expect(request.text).toContain('fs.write')
    expect(readAnswer(request)).toBeUndefined()

    const signature = signConsent(owner, challenge)
    const answer = deliver(consentAnswer(signature), owner, being)
    expect(readAnswer(answer)).toEqual({ signature })
    expect(answer.text).toBe('已同意')
    expect(readRequest(answer)).toBeUndefined()

    const refusal = deliver(consentAnswer(), owner, being)
    expect(readAnswer(refusal)).toEqual({})
    expect(refusal.text).toBe('已拒绝')
  })

  it('ignores malformed parts from a contact', () => {
    const part = (type: string, data?: unknown) => deliver({ text: 'x', parts: [{ type, data }] })
    for (const data of [
      undefined,
      { challenge: 7, path: [] },
      { challenge, path: 'x' },
      { challenge, path: [7] },
      { challenge: 'not a consent', path: [] },
    ])
      expect(readRequest(part('x-friday-consent', data))).toBeUndefined()
    for (const data of [undefined, { signature: 7 }, { signature: 'x' }])
      expect(readAnswer(part('x-friday-consent-reply', data))).toBeUndefined()
    expect(readRequest(deliver({ text: 'x' }))).toBeUndefined()
  })

  it('refuses to send a request that nobody could read', () => {
    expect(() => consentRequest('yes', [])).toThrow('Invalid consent request')
  })
})
