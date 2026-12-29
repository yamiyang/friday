import { expect, it } from 'vitest'
import { parseMessageContent } from '@friday/schema'
import { createIdentity, openWrap, sealMessage, rumorToMessage } from '../src'

it('validates an explicit versioned bounded system snapshot without changing the user text', () => {
  const system = { v: 1, text: '  private\nsecond line  ' }
  expect(parseMessageContent({ text: 'hello', system })).toEqual({ ok: true, value: { text: 'hello', system } })
  expect(parseMessageContent({ text: 'hello', system: { v: 1, text: '' } })).toMatchObject({ ok: true, value: { system: { text: '' } } })
  for (const bad of [null, { v: 2, text: '' }, { v: true, text: '' }, { v: 1, text: 3 }, { v: 1, text: 'x'.repeat(8001) }, { v: 1, text: '', extra: true }]) {
    expect(parseMessageContent({ text: 'hello', system: bad }).ok).toBe(false)
  }
})

it('rejects malformed, duplicate and oversized encrypted system tags', () => {
  const author = createIdentity().identity.pubkey
  const peer = createIdentity().identity.pubkey
  const base = { id: 'a'.repeat(64), pubkey: author, kind: 14, created_at: 1, content: 'hello', tags: [['p', peer]] }
  for (const values of [['{'], [JSON.stringify({ v: 2, text: '' })], [JSON.stringify({ v: 1, text: 'x'.repeat(8001) })], [JSON.stringify({ v: 1, text: '' }), JSON.stringify({ v: 1, text: '' })]]) {
    expect(rumorToMessage({ ...base, tags: [...base.tags, ...values.map(raw => ['friday-system', raw])] })).toBeNull()
  }
})

it('carries changed, cleared and absent snapshots through real authenticated encrypted wraps independently', () => {
  const owner = createIdentity().identity
  const a = createIdentity().identity
  const b = createIdentity().identity
  for (const text of ['private fixture\nA', 'changed fixture', '']) {
    const system = { v: 1 as const, text }
    const sealed = sealMessage(owner, [a.pubkey], { text: 'normal user message', system } as any, { createdAt: 1 })
    const wrap = sealed.wraps.find(w => w.recipient === a.pubkey)!.event
    expect(JSON.stringify(wrap)).not.toContain('private fixture')
    expect(openWrap(a, wrap)).toMatchObject({ text: 'normal user message', system })
    expect(openWrap(b, wrap)).toBeNull()
  }
  const plain = sealMessage(owner, [a.pubkey], { text: 'legacy' }, { createdAt: 2 })
  expect(openWrap(a, plain.wraps[0]!.event)).not.toHaveProperty('system')
})
