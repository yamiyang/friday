import 'fake-indexeddb/auto'
import { describeChatStore } from '@friday/core/testing'
import { describe, expect, it } from 'vitest'
import { IdbChatStore } from '../src'

let n = 0
describeChatStore('indexeddb', async () => new IdbChatStore(`friday-test-${++n}`))

describe('IdbChatStore', () => {
  it('persists across reopen', async () => {
    const first = new IdbChatStore('persist')
    await first.setMeta('k', 'v')
    await first.close()
    const second = new IdbChatStore('persist')
    expect(await second.getMeta('k')).toBe('v')
    await second.close()
  })
})
