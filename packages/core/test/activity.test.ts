import { describe, expect, it } from 'vitest'
import { AgentActivityTracker, activityPart, isAgentActivityControl, parseAgentActivity, ACTIVITY_REJECTION_REASONS } from '../src/activity'

const owner = 'a'.repeat(64), agent = 'b'.repeat(64), request = 'c'.repeat(64), newer = 'd'.repeat(64)
const data = (extra = {}) => ({ v: 1, owner, agent, conversation: 'dm', request, seq: 1, state: 'active', at: 10000, ttl: 8000, ...extra })
const message = (extra = {}, envelope = {}) => ({ id: 'e'.repeat(64), author: agent, participants: [owner, agent], conversationId: 'dm', createdAt: 10, text: '', parts: [activityPart(data(extra) as any)], ...envelope })
function tracker() { const t = new AgentActivityTracker(owner); t.registerRequest(agent, 'dm', request, 9000); return t }

describe('authenticated ephemeral agent activity', () => {
  it('returns detached fixed-field diagnostics with exact rejection categories and receiver/sender ages', () => {
    const cases = [
      ['unpaired', message(), 10000, false],
      ['invalid_envelope', message({}, { text: 'PRIVATE' }), 10000, true],
      ['invalid_payload', message({ v: 2, reason: 'PRIVATE' }), 10000, true],
      ['scope_mismatch', message({ owner: 'f'.repeat(64) }), 10000, true],
      ['request_missing', message({ request: newer }), 10000, true],
      ['before_request', message({ at: 6999 }), 10000, true],
      ['clock_future', message({ at: 12001 }), 10000, true],
      ['signal_expired', message({ at: 9000, ttl: 1000 }), 10000, true],
      ['request_expired', message({ at: 86409000 }), 86409000, true],
    ] as const
    for (const [reason, msg, now, paired] of cases) {
      const t = tracker()
      expect(t.accept(msg, now, paired)).toBe(false)
      const d = t.diagnostics(agent, 'dm', now + 123)
      expect(d.rejected[reason]).toBe(1)
      expect(d.controlReceived).toBe(1)
      expect(d.accepted).toBe(0)
      expect(d.ageMs).toBe(123)
      expect(Object.keys(d.rejected)).toEqual([...ACTIVITY_REJECTION_REASONS])
      expect(JSON.stringify(d)).not.toMatch(/PRIVATE|[a-f0-9]{64}/)
      d.rejected[reason] = 999
      expect(t.diagnostics(agent, 'dm', now).rejected[reason]).toBe(1)
      expect(t.current(agent, 'dm', now)).toBeUndefined()
    }
    const t = tracker()
    t.noteSend(agent, 'dm', false)
    t.accept(message({ request: newer }), 10000)
    expect(t.diagnostics(agent, 'dm', 10123).signalAgeMs).toBe(123)
    t.accept(message(), 10000)
    t.accept(message(), 10001)
    expect(t.diagnostics(agent, 'dm', 10001).rejected.sequence).toBe(1)
    t.accept(message({ seq: 2, state: 'completed' }), 10002)
    t.accept(message({ seq: 3 }), 10003)
    expect(t.diagnostics(agent, 'dm', 10003).rejected.terminal).toBe(1)
    const empty = new AgentActivityTracker(owner)
    empty.noteSend(agent, 'dm', true)
    expect(empty.diagnostics(agent, 'dm', 10000).requestRegistered).toBe(false)
  })
  it('bounds diagnostic scope records without changing authorized requests', () => {
    const t = tracker()
    t.accept(message(), 10000)
    for (let i = 0; i < 256; i++) t.noteSend(agent, `scope-${i}`, false)
    expect(t.diagnostics(agent, 'dm', 10001).controlReceived).toBe(0)
    expect(t.current(agent, 'dm', 10001)?.state).toBe('active')
    expect(t.diagnostics(agent, 'scope-255', 10001).pairedAtSend).toBe(false)
    expect(new AgentActivityTracker(owner).diagnostics(agent, 'dm').controlReceived).toBe(0)
  })
  it('strictly parses bounded operational data and hides even malformed controls', () => {
    expect(parseAgentActivity(data())).toEqual(data())
    for (const extra of [{ v: 2 }, { seq: 0 }, { seq: 1.5 }, { ttl: 999999 }, { state: 'thinking' }, { reason: 'sensitive' }, { owner: 'spoof' }, { at: Infinity }]) expect(parseAgentActivity(data(extra))).toBeUndefined()
    expect(isAgentActivityControl({ parts: [{ type: 'x-agent-activity', data: 'bad' }] })).toBe(true)
  })
  it('requires a live registered owner request and authenticated exact DM scope', () => {
    expect(new AgentActivityTracker(owner).accept(message(), 10000)).toBe(false)
    for (const env of [{ author: owner }, { group: 'g' }, { participants: [owner, agent, 'f'.repeat(64)] }, { conversationId: 'other' }, { text: 'hidden text' }]) expect(tracker().accept(message({}, env), 10000)).toBe(false)
    for (const extra of [{ owner: 'f'.repeat(64) }, { agent: owner }, { request: newer }, { at: 100 }, { at: 20000 }]) expect(tracker().accept(message(extra), 10000)).toBe(false)
    expect(tracker().accept(message(), 10000)).toBe(true)
  })
  it('expires without claiming success and cannot replay or revive a terminal request', () => {
    const t = tracker(); expect(t.accept(message(), 10000)).toBe(true)
    expect(t.current(agent, 'dm', 10001)?.state).toBe('active')
    expect(t.current(agent, 'dm', 18000)).toBeUndefined()
    expect(t.accept(message(), 18001)).toBe(false)
    expect(t.accept(message({ seq: 2, state: 'completed', at: 18001 }), 18001)).toBe(true)
    expect(t.accept(message({ seq: 3, at: 18002 }), 18002)).toBe(false)
  })
  it('ignores reorder/duplicate and old completion never clears a newer request', () => {
    const t = tracker(); t.accept(message(), 10000)
    t.registerRequest(agent, 'dm', newer, 10001)
    expect(t.accept(message({ request: newer, seq: 1, at: 10002 }), 10002)).toBe(true)
    expect(t.accept(message({ request: newer, seq: 1, state: 'failed', at: 10003 }), 10003)).toBe(false)
    expect(t.accept(message({ seq: 2, state: 'cancelled', at: 10003 }), 10003)).toBe(true)
    expect(t.current(agent, 'dm', 10003)?.request).toBe(newer)
    t.accept(message({ request: newer, seq: 2, state: 'failed', at: 10004 }), 10004)
    expect(t.current(agent, 'dm', 10004)).toBeUndefined()
    expect(t.accept(message({ seq: 3, at: 10005 }), 10005)).toBe(false)
  })
  it('never promotes older active traffic after newer activity ends, and rejects duplicate parts', () => {
    const t = tracker(); t.registerRequest(agent, 'dm', newer, 10001)
    t.accept(message({ request: newer, at: 10002 }), 10002)
    t.accept(message({ request: newer, seq: 2, state: 'completed', at: 10003 }), 10003)
    t.accept(message({ at: 10004, seq: 2 }), 10004)
    expect(t.current(agent, 'dm', 10004)).toBeUndefined()
    expect(t.accept(message({}, { parts: [activityPart(data() as any), activityPart(data() as any)] }), 10004)).toBe(false)
  })
})
