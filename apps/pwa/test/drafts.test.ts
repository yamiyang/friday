import { createIdentity } from '@friday/core'
import { expect, it, vi } from 'vitest'
import { LocalDraft } from '../src/lib/drafts'

function setup() {
  const records = new Map<string, string>()
  const storage = {
    get length() {
      return records.size
    },
    key: (index: number) => [...records.keys()][index] ?? null,
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => void records.set(key, value),
    removeItem: (key: string) => void records.delete(key),
  }
  const identity = createIdentity().identity
  return { storage, identity, draft: new LocalDraft(storage, identity, 'alice') }
}

it('rejects bad draft formats and ciphertext copied between conversations', () => {
  const { storage, identity, draft } = setup()
  for (const data of [
    { v: 2, chunks: [] },
    { v: 1, chunks: null },
    { v: 1, chunks: [3] },
  ]) {
    storage.setItem(draft.key, JSON.stringify(data))
    expect(() => draft.read()).toThrow('Invalid local draft')
  }
  const other = new LocalDraft(storage, identity, 'another')
  const version = other.write('another secret').version!
  storage.setItem(draft.key, version)
  expect(() => draft.read()).toThrow('Invalid local draft context')
  expect(other.clearSent(version)).toBe(true)
})

it('announces only the revision that was cleared', () => {
  const { draft } = setup()
  const cleared = vi.fn()
  const stop = draft.onClear(cleared)
  const old = draft.write('one').version!
  const latest = draft.write('two').version!
  draft.clearSent(old)
  expect(draft.read().text).toBe('two')
  draft.clearSent(latest)
  expect(cleared).toHaveBeenLastCalledWith(latest)
  expect(draft.read().text).toBe('')
  const other = vi.fn()
  const stopOther = draft.onClear(other)
  stop()
  draft.clearSent(draft.write('three').version)
  expect(cleared).toHaveBeenCalledOnce()
  expect(other).toHaveBeenCalledOnce()
  stopOther()
})

it('round-trips a long draft and escapes the conversation in its key', () => {
  const { storage, identity } = setup()
  const draft = new LocalDraft(storage, identity, 'agent/main')
  const text = '草稿'.repeat(6000)
  draft.write(text)
  expect(storage.getItem(draft.key)).not.toContain('草稿')
  expect(draft.key).toContain('agent%2Fmain')
  expect(new LocalDraft(storage, identity, 'agent/main').read().text).toBe(text)
})
