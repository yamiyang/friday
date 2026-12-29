import { createIdentity, decryptLocalData, encryptLocalData } from '../src/index'
import { expect, it } from 'vitest'

it('roundtrips Unicode and large local data with randomized authenticated encryption', () => {
  const identity = createIdentity().identity
  const text = '中文😀\n  '.repeat(12000)
  const chunks = encryptLocalData(identity, text)
  expect(chunks.length).toBeGreaterThan(1)
  expect(decryptLocalData(identity, chunks)).toBe(text)
  expect(encryptLocalData(identity, text)).not.toEqual(chunks)
  expect(() => decryptLocalData(createIdentity().identity, chunks)).toThrow()
  const tampered = [...chunks]
  tampered[0] = chunks[0]!.slice(0, -4) + 'AAAA'
  expect(() => decryptLocalData(identity, tampered)).toThrow()
})
