import { describeContactTransactions } from '@friday/core/testing'
import { SqliteChatStore } from '../src'

describeContactTransactions('SQLite', () => new SqliteChatStore(':memory:'))
