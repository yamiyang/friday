import { expect, it } from 'vitest'
import { MemoryChatStore, checkContactTransaction } from '../src/store'
import { describeContactTransactions } from './store-contract'

describeContactTransactions('Memory', () => new MemoryChatStore())

it('accepts no transaction constraints and propagates the application guard', () => {
  expect(checkContactTransaction()).toBeUndefined()
  expect(() =>
    checkContactTransaction({
      check: () => {
        throw new Error('revoked')
      },
    }),
  ).toThrow('revoked')
})
