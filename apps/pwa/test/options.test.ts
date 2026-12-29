import { describe, expect, it } from 'vitest'
import { parseOptions } from '../src/lib/options'

const config = { question: '选择方案', choices: ['方案一', '方案二'] }
const parse = (value: unknown) => parseOptions(JSON.stringify(value))
describe('strict options JSON contract', () => {
  it('accepts the minimal contract with multiple defaulting to false', () => {
    expect(parse(config)).toEqual({ ...config, multiple: false })
    expect(parse({ ...config, multiple: true })).toEqual({ ...config, multiple: true })
  })
  it('accepts exact maximum lengths and eight unique choices', () => {
    const value = { question: '问'.repeat(300), choices: Array.from({ length: 8 }, (_, i) => `${i}${'选'.repeat(199)}`), multiple: false }
    expect(parse(value)).toEqual(value)
  })
  it.each([
    null, [], 'text', 1, true, {}, { choices: ['a', 'b'] }, { question: 'q' },
    { ...config, question: '' }, { ...config, question: ' \n ' }, { ...config, question: 1 },
    { ...config, question: 'q'.repeat(301) },
    { ...config, choices: [] }, { ...config, choices: ['a'] }, { ...config, choices: 'a,b' },
    { ...config, choices: ['a', 2] }, { ...config, choices: ['', 'b'] }, { ...config, choices: [' ', 'b'] },
    { ...config, choices: ['a'.repeat(201), 'b'] }, { ...config, choices: ['a', 'a'] }, { ...config, choices: ['a', ' a '] },
    { ...config, choices: Array.from({ length: 9 }, (_, i) => `${i}`) },
    { ...config, multiple: null }, { ...config, multiple: 0 }, { ...config, multiple: 'true' },
    { ...config, command: 'anything' }, { ...config, action: 'anything' }, { ...config, url: 'https://example.test' },
    { ...config, nested: {} }, { ...config, constructor: {} },
  ])('rejects invalid types, unknown fields and limits: %j', (value) => expect(parse(value)).toBeNull())
  it.each(['{bad}', '/*comment*/ {}', '{"question":"q","choices":["a","b"],}', '({question:"q",choices:["a","b"]})', `${JSON.stringify(config)} trailing`, ' '.repeat(20000) + JSON.stringify(config)])('rejects non-JSON or oversized input', (value) => expect(parseOptions(value)).toBeNull())
  it('rejects a JSON prototype field as an unknown property', () => {
    expect(parseOptions('{"question":"q","choices":["a","b"],"__proto__":{"action":"run"}}')).toBeNull()
  })
})
