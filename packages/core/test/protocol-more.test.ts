import { expect, it, vi } from 'vitest'
import { finalizeEvent } from 'nostr-tools/pure'
import {
  activityPart,
  AgentActivityTracker,
  parseAgentActivity,
  type AgentActivity,
} from '../src/activity'
import { conversationId } from '../src/conversation'
import {
  authenticatedDeviceControl,
  deviceControlPart,
  parseDeviceControl,
  validDeviceControlRumor,
  type DeviceControl,
} from '../src/device-control'
import { createEnrollmentTicket, verifyEnrollmentTicket } from '../src/enrollment'
import { imageUploadAuth } from '../src/http-auth'
import {
  HUMAN_TYPING_WINDOW_MS,
  HumanTypingTracker,
  humanTypingPart,
  parseHumanTyping,
  type HumanTyping,
} from '../src/human-typing'
import { identityFromSecretKey, parseChatInvite } from '../src/identity'
import { buildRumor, type ChatMessage } from '../src/message'
import { createUserSeed } from '../src/profile'
import {
  listConversationPromises,
  parsePromiseData,
  projectPromises,
  promisePart,
} from '../src/promises'
import { MemoryChatStore } from '../src/store'
import { openWrapAs, sealGroupMessage } from '../src/wrap'

const alice = identityFromSecretKey(new Uint8Array(32).fill(1))
const bob = identityFromSecretKey(new Uint8Array(32).fill(2))
const owner = alice.pubkey
const agent = bob.pubkey
const participants = [owner, agent]
const conversation = conversationId(participants)
const uuid = '54ede1af-ab9e-45a8-b44a-909a38ce032e'
const now = 10_000
const hex = (i: number) => i.toString(16).padStart(64, '0')
const activity: AgentActivity = {
  v: 1,
  agent,
  owner,
  conversation,
  request: hex(1),
  at: now,
  seq: 1,
  state: 'active',
  ttl: 8000,
}
function update(data: AgentActivity) {
  return {
    text: '',
    author: data.agent,
    participants: [owner, data.agent],
    conversationId: data.conversation,
    parts: [activityPart(data)],
  }
}

it('rejects malformed activity data without recording a request or timestamp', () => {
  for (const input of [
    null,
    [],
    1,
    { ...activity, conversation: '' },
    { ...activity, conversation: 'x'.repeat(257) },
  ])
    expect(parseAgentActivity(input)).toBeUndefined()
  const tracker = new AgentActivityTracker(owner)
  tracker.registerRequest(agent, conversation, activity.request, NaN)
  expect(tracker.accept(update(activity), NaN)).toBe(false)
  expect(tracker.diagnostics(agent, conversation, now)).toMatchObject({
    requestRegistered: false,
    ageMs: null,
    rejected: { invalid_envelope: 1 },
  })
  expect(tracker.accept({ ...update(activity), parts: [{ type: 'other' }] }, now)).toBe(false)
  expect(tracker.diagnostics(agent, conversation, now).rejected.invalid_payload).toBe(1)
})

it('duplicate registrations cannot refresh a request and expired records are pruned on new sends', () => {
  const tracker = new AgentActivityTracker(owner)
  const tomorrow = now + 24 * 60 * 60 * 1000
  tracker.registerRequest(agent, conversation, activity.request, now)
  tracker.registerRequest(agent, conversation, activity.request, tomorrow - 1)
  expect(tracker.accept(update({ ...activity, at: tomorrow }), tomorrow)).toBe(false)
  tracker.registerRequest(agent, conversation, hex(2), tomorrow)
  expect(tracker.accept(update({ ...activity, at: tomorrow }), tomorrow)).toBe(false)
  expect(tracker.diagnostics(agent, conversation, tomorrow).rejected).toMatchObject({
    request_expired: 1,
    request_missing: 1,
  })
})

it('bounds conversation heads, drops all requests for an evicted head and clears only the selected agent', () => {
  const tracker = new AgentActivityTracker(owner)
  const activate = (conversation: string, id: number, author = agent) => {
    const data = { ...activity, agent: author, conversation, request: hex(id) }
    tracker.registerRequest(author, conversation, data.request, now)
    expect(tracker.accept(update(data), now)).toBe(true)
    return data
  }
  for (let i = 0; i < 256; i++) activate('room-' + i, i)
  const renewed = activate('room-0', 256)
  activate('room-256', 257)
  expect(tracker.accept(update({ ...renewed, seq: 2 }), now)).toBe(false)
  expect(tracker.diagnostics(agent, 'room-0', now).rejected.request_missing).toBe(1)
  const other = activate('room-256', 258, hex(500))
  tracker.clearAgent(agent)
  expect(tracker.current(agent, 'room-256', now)).toBeUndefined()
  expect(tracker.current(other.agent, other.conversation, now)).toEqual(other)
})

function typing(sender: string, at = now): HumanTyping {
  return {
    v: 1,
    sender,
    recipient: owner,
    stream: uuid,
    conversation: conversationId([sender, owner]),
    startedAt: at,
    at,
    state: 'active',
    seq: 1,
    ttl: 8000,
  }
}

it('refuses malformed typing streams on receive and before sending', () => {
  const invalid = { ...typing(agent), stream: 'not a UUID' }
  for (const input of [null, [], invalid]) expect(parseHumanTyping(input)).toBeUndefined()
  expect(() => humanTypingPart(invalid)).toThrow('Invalid human typing control')
  expect(
    new HumanTypingTracker(owner).accept({ ...update(activity), parts: [{ type: 'other' }] }, now),
  ).toBe(false)
})

it('preserves live typing leases under load and frees capacity when the replay window closes', () => {
  const tracker = new HumanTypingTracker(owner)
  const accept = (data: HumanTyping) =>
    tracker.accept(
      {
        author: data.sender,
        participants: [data.sender, owner],
        conversationId: data.conversation,
        text: '',
        parts: [humanTypingPart(data)],
      },
      data.at,
    )
  for (let i = 1; i <= 256; i++) expect(accept(typing(hex(i)))).toBe(true)
  expect(accept(typing(agent))).toBe(false)
  expect(tracker.current(hex(1), typing(hex(1)).conversation, now)).toEqual(typing(hex(1)))
  expect(accept(typing(agent, now + HUMAN_TYPING_WINDOW_MS + 2000))).toBe(true)
})

const request: DeviceControl = {
  v: 1,
  sender: owner,
  recipient: agent,
  conversation,
  requestId: uuid,
  at: now,
  expiresAt: now + 5000,
  type: 'list-request',
}
const message: ChatMessage = {
  id: hex(1),
  author: owner,
  participants,
  conversationId: conversation,
  text: '',
  createdAt: 10,
  parts: [deviceControlPart(request)],
}

it('requires typed control parts and device UUIDs even on revocations', () => {
  expect(
    authenticatedDeviceControl({ ...message, parts: [{ type: 'x-other', data: {} }] }),
  ).toBeUndefined()
  for (const type of ['route-revoke', 'route-revoke-result', 'revoke-request', 'revoke-result']) {
    expect(parseDeviceControl({ ...request, type, deviceId: 'bad' })).toBeUndefined()
    expect(parseDeviceControl({ ...request, type, deviceId: uuid })).toMatchObject({
      type,
      deviceId: uuid,
    })
  }
})

it('checks raw recipients, reserved tags and JSON independently of the decoded control', () => {
  const rumor = {
    ...buildRumor(owner, [agent], { text: '', parts: message.parts }, { createdAt: 10 }),
    id: message.id,
  }
  const valid = (tags: string[][]) => validDeviceControlRumor({ ...rumor, tags }, message)
  expect(valid(rumor.tags)).toBe(true)
  for (const key of ['group', 'friday-system', 'e'])
    expect(valid([...rumor.tags, [key]])).toBe(false)
  const friday = rumor.tags.find((tag) => tag[0] === 'friday')!
  expect(valid([friday, ['p', owner]])).toBe(false)
  expect(valid([...rumor.tags, ['p', agent]])).toBe(false)
  expect(
    valid([
      ['p', agent],
      ['friday', '{'],
    ]),
  ).toBe(false)
})

it('valid signatures cannot turn malformed enrollment payloads into tickets', () => {
  const ticket = createEnrollmentTicket(
    alice,
    { agents: [agent], relays: ['wss://chat.example/relay'] },
    now,
  )
  const data = JSON.parse(ticket.content)
  for (const content of [
    '{',
    'null',
    '[]',
    JSON.stringify({ ...data, nonce: 'invalid' }),
    JSON.stringify({ ...data, owner: hex(500) }),
  ]) {
    const signed = finalizeEvent(
      { kind: ticket.kind, tags: ticket.tags, created_at: ticket.created_at, content },
      alice.secretKey,
    )
    expect(verifyEnrollmentTicket(signed, now)).toBeUndefined()
  }
})

it('declines malformed or duplicate relay destinations and control characters in device names', () => {
  for (const options of [
    { relays: ['not a url'] },
    { relays: ['https://chat.example'] },
    { relays: ['wss://user@chat.example'] },
    { relays: ['wss://chat.example', 'wss://chat.example'] },
    { relays: ['wss://chat.example'], name: 'Laptop\nphone' },
  ])
    expect(() => createEnrollmentTicket(alice, { agents: [agent], ...options }, now)).toThrow(
      'INVALID_ENROLLMENT',
    )
})

it('rejects private control messages in groups and requires the correct group label when opening', () => {
  expect(() =>
    sealGroupMessage(alice, agent, 'team', { text: '', parts: message.parts }, { createdAt: 10 }),
  ).toThrow('Invalid encrypted control envelope')
  const { wraps } = sealGroupMessage(alice, agent, 'team', { text: 'Hello' }, { createdAt: 10 })
  const event = wraps[0]!.event
  expect(openWrapAs([{ secretKey: bob.secretKey, group: owner }], event)).toBeNull()
  expect(openWrapAs([{ secretKey: bob.secretKey, group: agent }], event)?.text).toBe('Hello')
})

it('does not sign uploads for arbitrary paths, fragments, credentials or malformed digests', () => {
  const url = 'https://chat.example/relay?cdn='
  for (const invalid of [
    url + '#secret',
    'https://user@chat.example/relay?cdn=',
    'https://chat.example/upload?cdn=',
    'ftp://chat.example/relay?cdn=',
  ])
    expect(() => imageUploadAuth(alice, invalid, hex(1))).toThrow('Invalid image upload endpoint')
  expect(() => imageUploadAuth(alice, url, 'abc')).toThrow('Invalid image upload endpoint')
})

it('rejects empty inviter keys even when a display name is present', () => {
  expect(parseChatInvite('#/add?u=&n=Alice')).toBeNull()
})

it('keeps the public profile seed a positive decimal even for a zero-filled entropy sample', () => {
  const random = vi.spyOn(crypto, 'getRandomValues').mockImplementationOnce((bytes) => bytes)
  try {
    expect(createUserSeed()).toBe('1')
  } finally {
    random.mockRestore()
  }
})

it('ignores symbols and accessors in untrusted promise data without executing getters', () => {
  const data = { v: 1, action: 'complete', id: uuid }
  const getter = vi.fn(() => uuid)
  expect(parsePromiseData({ ...data, [Symbol('extra')]: true })).toBeUndefined()
  expect(
    parsePromiseData(Object.defineProperty({ ...data }, 'id', { get: getter })),
  ).toBeUndefined()
  expect(getter).not.toHaveBeenCalled()
})

it('distinguishes malformed promises and non-promise metadata when reconciling message copies', () => {
  const part = promisePart({ v: 1, action: 'create', id: uuid, title: 'Review', due: 12 })
  const create = { ...message, parts: [part] }
  expect(projectPromises([create])).toHaveLength(1)
  expect(projectPromises([create, message])).toEqual([])
  expect(
    projectPromises([create, { ...message, parts: [{ type: 'x-promise', data: null }] }]),
  ).toEqual([])
})

it('fails instead of returning a partial promise list if an oversized store page repeats', async () => {
  const store = new MemoryChatStore()
  const list = vi.spyOn(store, 'listMessages').mockResolvedValue(Array(512).fill(message))
  await expect(listConversationPromises(store, conversation)).rejects.toThrow(
    'Promise history could not be loaded completely',
  )
  expect(list.mock.calls.map(([, page]) => page?.limit)).toEqual([256, 512])
})
