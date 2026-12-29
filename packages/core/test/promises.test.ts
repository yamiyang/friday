import { describe, expect, it } from 'vitest'
import { conversationId } from '../src/conversation'
import type { ChatMessage } from '../src/message'
import { MemoryChatStore } from '../src/store'
import * as promises from '../src/promises'

const alice = 'a'.repeat(64), bob = 'b'.repeat(64), carol = 'c'.repeat(64)
const id = '12345678-1234-4234-8234-123456789abc'
const conversation = conversationId([alice, bob])
const create = { v: 1, action: 'create', id, title: 'Ship a tested report', due: 1800000000 }
function message(n: number, data: unknown, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id: n.toString(16).padStart(64, '0'), conversationId: conversation, author: alice,
    participants: [alice, bob], createdAt: n, text: 'human text', parts: [{ type: 'x-promise', data }], ...extra }
}

describe('Promise contract and projection', () => {
  it('exposes a validating factory with an exact versioned contract', () => {
    expect(promises.promisePart(create)).toEqual({ type: 'x-promise', data: create })
    expect(promises.parsePromiseData(create)).toEqual(create)
    for (const data of [null, [], { ...create, author: bob }, { ...create, v: 2 }, { ...create, id: 'bad' },
      { ...create, id: id.toUpperCase() }, { ...create, title: ' ' }, { ...create, title: 'x'.repeat(2001) },
      { ...create, due: NaN }, { ...create, due: Infinity }, { ...create, due: -1 }, { ...create, due: 1.5 },
      { v: 1, action: 'complete', id, due: 12 }, { v: 1, action: 'nudge', id, title: 'spoof' },
      { ...create, action: 'delete' }, Object.create(create)]) {
      expect(promises.parsePromiseData(data)).toBeUndefined()
      expect(() => promises.promisePart(data)).toThrow()
    }
    expect(promises.parsePromiseData({ ...create, title: 'x'.repeat(2000), due: 0 })).toBeDefined()
    expect(promises.promisePart({ v: 1, action: 'complete', id })).toEqual({ type: 'x-promise', data: { v: 1, action: 'complete', id } })
  })

  it('projects complete before create arrival, ignoring payload identity and other conversations', () => {
    const replyTo = message(10, create).id
    const messages = [message(20, { v: 1, action: 'complete', id }, { replyTo }), message(10, create),
      message(13, { v: 1, action: 'complete', id }, { author: bob, replyTo }),
      message(14, { v: 1, action: 'complete', id, author: alice }, { author: bob, replyTo }),
      message(15, { v: 1, action: 'nudge', id }, { author: bob, replyTo }),
      message(16, { v: 1, action: 'nudge', id }, { replyTo, conversationId: conversationId([alice, carol]), participants: [alice, carol] })]
    expect(promises.projectPromises(messages)).toEqual([{ id, title: create.title, due: create.due,
      author: alice, createdAt: 10, messageId: messages[1]!.id, conversation, completedAt: 20, nudgeCount: 1 }])
    expect(promises.projectPromises([...messages].reverse())).toEqual(promises.projectPromises(messages))
  })

  it('resolves same-author create duplicates and first completion by stable time/message id; deduplicates replay', () => {
    const first = message(10, create)
    const conflict = message(11, { ...create, title: 'Duplicate' })
    const complete = message(15, { v: 1, action: 'complete', id }, { replyTo: first.id })
    const nudge = message(12, { v: 1, action: 'nudge', id }, { author: bob, replyTo: first.id })
    const messages = [conflict, first, first, nudge, nudge, message(30, { v: 1, action: 'complete', id }, { replyTo: first.id }), complete]
    expect(promises.projectPromises(messages)).toHaveLength(1)
    expect(promises.projectPromises(messages)[0]).toMatchObject({ author: alice, title: create.title, completedAt: 15, nudgeCount: 1 })
    expect(promises.projectPromises(messages.reverse())).toEqual(promises.projectPromises([...messages].reverse()))
    const tied = message(10, { ...create, title: 'Second' }, { id: 'f'.repeat(64) })
    expect(promises.projectPromises([tied, first])[0]!.messageId).toBe(first.id)
  })

  it('fails closed for conflicting same-message copies, duplicate parts and invalid authenticated context', () => {
    const first = message(10, create)
    const collision = { ...first, author: bob }
    expect(promises.projectPromises([first, collision])).toEqual([])
    expect(promises.projectPromises([collision, first])).toEqual([])
    expect(promises.projectPromises([{ ...first, parts: [...first.parts!, ...first.parts!] }])).toEqual([])
    expect(promises.projectPromises([message(10, create, { author: carol })])).toEqual([])
    expect(promises.projectPromises([message(10, create, { conversationId: 'bad' })])).toEqual([])
    expect(promises.projectPromises([message(10, create, { createdAt: NaN })])).toEqual([])
  })

  it('isolates identical ids in separate conversations and permits group members to nudge, not complete others', () => {
    const group = 'd'.repeat(64)
    const context = { group, conversationId: group, participants: [alice, group] }
    const replyTo = message(10, create, context).id
    const messages = [message(10, create, context), message(11, { v: 1, action: 'nudge', id }, { ...context, replyTo, author: bob, participants: [bob, group] }),
      message(12, { v: 1, action: 'complete', id }, { ...context, replyTo, author: bob, participants: [bob, group] }), message(13, create)]
    const items = promises.projectPromises(messages)
    expect(items).toHaveLength(2)
    expect(items.find(p => p.conversation === group)).toMatchObject({ author: alice, nudgeCount: 1 })
    expect(items.every(p => p.completedAt === undefined)).toBe(true)
    expect(promises.projectPromises([message(10, create, { ...context, group: 'e'.repeat(64) })])).toEqual([])
  })

  it('keeps Alice ownership and completion when Bob copies the UUID and backdates creation', () => {
    const original = message(10, create)
    const attack = message(5, { ...create, title: 'Bob copy' }, { author: bob })
    const complete = message(20, { v: 1, action: 'complete', id }, { replyTo: original.id })
    const items = promises.projectPromises([complete, original, attack])
    expect(items).toHaveLength(2)
    expect(items.find(p => p.author === alice)).toMatchObject({ messageId: original.id, completedAt: 20 })
    expect(items.find(p => p.author === bob)!.messageId).toBe(attack.id)
    expect(items.find(p => p.author === bob)!.completedAt).toBeUndefined()
    expect(promises.projectPromises([attack, original, complete])).toEqual(items)
    const bobComplete = message(21, { v: 1, action: 'complete', id }, { author: bob, replyTo: attack.id })
    const bobNudge = message(22, { v: 1, action: 'nudge', id }, { replyTo: attack.id })
    const completed = promises.projectPromises([bobComplete, bobNudge, complete, original, attack])
    expect(completed.find(p => p.author === alice)).toMatchObject({ completedAt: 20, nudgeCount: 0 })
    expect(completed.find(p => p.author === bob)).toMatchObject({ completedAt: 21, nudgeCount: 1 })
  })

  it('binds completion and nudge to the exact create reference, not merely UUID or author', () => {
    const original = message(10, create)
    const duplicate = message(11, { ...create, title: 'same author duplicate' })
    const otherId = '22345678-1234-4234-8234-123456789abc'
    const other = message(12, { ...create, id: otherId })
    const actions = [
      message(20, { v: 1, action: 'complete', id }),
      message(21, { v: 1, action: 'complete', id }, { replyTo: duplicate.id }),
      message(22, { v: 1, action: 'complete', id }, { replyTo: other.id }),
      message(23, { v: 1, action: 'complete', id }, { replyTo: original.id, author: bob }),
      message(24, { v: 1, action: 'nudge', id }, { author: bob }),
      message(25, { v: 1, action: 'nudge', id }, { replyTo: duplicate.id, author: bob }),
      message(26, { v: 1, action: 'nudge', id }, { replyTo: other.id, author: bob }),
      message(27, { v: 1, action: 'nudge', id }, { replyTo: 'bad', author: bob }),
      message(28, { v: 1, action: 'complete', id }, { replyTo: 'f'.repeat(64) }),
      message(29, { v: 1, action: 'complete', id }, { replyTo: original.id,
        conversationId: conversationId([alice, carol]), participants: [alice, carol] }),
    ]
    const untouched = promises.projectPromises([original, duplicate, other, ...actions]).find(p => p.id === id)!
    expect(untouched).toMatchObject({ messageId: original.id, nudgeCount: 0 })
    expect(untouched.completedAt).toBeUndefined()
    const valid = [message(30, { v: 1, action: 'complete', id }, { replyTo: original.id }),
      message(31, { v: 1, action: 'nudge', id }, { replyTo: original.id, author: bob })]
    expect(promises.projectPromises([...valid, ...actions, original, duplicate, other]).find(p => p.id === id))
      .toMatchObject({ completedAt: 30, nudgeCount: 1 })
  })

  it('rejects same-message copies with conflicting signed creation references', () => {
    const original = message(10, create)
    const nudge = message(20, { v: 1, action: 'nudge', id }, { replyTo: original.id, author: bob })
    const conflict = { ...nudge, replyTo: 'f'.repeat(64) }
    for (const copies of [[nudge, conflict], [conflict, nudge]]) {
      expect(promises.projectPromises([original, ...copies])[0]!.nudgeCount).toBe(0)
    }
  })

  it('bounds due to whole Unix seconds through 9999-12-31T23:59:59Z', () => {
    expect(promises.parsePromiseData({ ...create, due: 253402300799 })).toBeDefined()
    expect(new Date(253402300799 * 1000).toISOString()).toBe('9999-12-31T23:59:59.000Z')
    for (const due of [253402300800, 8640000000001, Number.MAX_SAFE_INTEGER]) {
      expect(promises.parsePromiseData({ ...create, due })).toBeUndefined()
      expect(() => promises.promisePart({ ...create, due })).toThrow('Invalid Promise data')
      expect(promises.projectPromises([message(10, { ...create, due })])).toEqual([])
    }
  })

  it('loads the entire store history, preserving more than a page at the same second', async () => {
    const store = new MemoryChatStore()
    await store.putMessage(message(1, create))
    for (let n = 2; n < 350; n++) await store.putMessage(message(n, null, { createdAt: 50, parts: undefined }))
    await store.putMessage(message(400, { v: 1, action: 'nudge', id }, { createdAt: 50, author: bob, replyTo: message(1, create).id }))
    expect(await promises.listConversationPromises(store, conversation)).toMatchObject([{ id, nudgeCount: 1 }])
    expect(await promises.listConversationPromises(store, 'missing')).toEqual([])
  })
})
