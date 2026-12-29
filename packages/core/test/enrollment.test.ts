import { expect, it } from 'vitest'
import { createIdentity } from '../src/identity'
import * as enrollment from '../src/enrollment'
import { conversationId } from '../src/conversation'
import { parseDeviceControl } from '../src/device-control'

it('signed ticket strictly binds public owner, selected agents, nonce, expiry and relays', () => {
  expect(enrollment.createEnrollmentTicket).toBeTypeOf('function')
  const owner = createIdentity().identity, agent = createIdentity().identity
  const now = Date.now()
  const ticket = enrollment.createEnrollmentTicket(owner, { agents: [agent.pubkey], relays: ['wss://example.com/relay'], name: 'Work PC' }, now)
  const parsed = enrollment.verifyEnrollmentTicket(ticket, now)
  expect(parsed?.owner).toBe(owner.pubkey)
  expect(parsed?.agents).toEqual([agent.pubkey])
  expect(JSON.stringify(ticket)).not.toContain(owner.nsec)
  expect(enrollment.verifyEnrollmentTicket(ticket, now + 300001)).toBeUndefined()
  const changed = structuredClone(ticket); changed.content = changed.content.replace(agent.pubkey, owner.pubkey)
  expect(enrollment.verifyEnrollmentTicket(changed, now)).toBeUndefined()
  const extra = { ...ticket, unexpected: 1 }
  expect(enrollment.verifyEnrollmentTicket(extra, now)).toBeUndefined()
  expect(() => enrollment.createEnrollmentTicket(owner, { agents: [], relays: ['https://example.com'] }, now)).toThrow()
})
it('enrollment and owner route/revoke controls are strict and recipient bound', () => {
  const owner = createIdentity().identity, agent = createIdentity().identity, machine = createIdentity().identity
  const now = Date.now(), deviceId = crypto.randomUUID()
  const ticket = enrollment.createEnrollmentTicket(owner, { agents: [agent.pubkey], relays: ['wss://example.com'] }, now)
  const base = { v: 1, sender: owner.pubkey, recipient: agent.pubkey, conversation: conversationId([owner.pubkey, agent.pubkey]), requestId: crypto.randomUUID(), at: now, expiresAt: now + 180000 }
  const grant = { ...base, type: 'route-grant', deviceId, pubkey: machine.pubkey, name: 'PC' }
  expect(parseDeviceControl(grant)).toEqual(grant)
  expect(parseDeviceControl({ ...grant, secret: 'no' })).toBeUndefined()
  expect(parseDeviceControl({ ...grant, pubkey: owner.pubkey })).toBeUndefined()
  expect(parseDeviceControl({ ...base, type: 'route-revoke', deviceId })).toBeDefined()
  expect(parseDeviceControl({ ...base, type: 'revoke-request', deviceId })).toBeDefined()
  expect(parseDeviceControl({ ...base, type: 'revoke-result', deviceId })).toBeDefined()
  const result = { ...base, sender: machine.pubkey, recipient: owner.pubkey, conversation: conversationId([machine.pubkey, owner.pubkey]), type: 'enrollment-result', ticket, deviceId, name: 'PC', platform: 'linux' }
  expect(parseDeviceControl(result)).toBeDefined()
  expect(parseDeviceControl({ ...result, recipient: agent.pubkey, conversation: conversationId([machine.pubkey, agent.pubkey]) })).toBeUndefined()
})
