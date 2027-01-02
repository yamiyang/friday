import { SessionMessageSchema, type SessionMessage, type SessionSummary } from '@friday/schema'
import { z } from 'zod'
import { postPersonal } from './personal'

const member = z.object({
  id: z.string().min(1),
  name: z.string(),
  kind: z.enum(['human', 'being', 'agent']),
  role: z.enum(['owner', 'participant', 'observer']),
  address: z.string().optional(),
})
export type GroupMember = z.infer<typeof member>
export const groupMessageSchema = SessionMessageSchema.extend({
  groupId: z.string().min(1),
  urgent: z.literal(true).optional(),
})
export type GroupMessage = z.infer<typeof groupMessageSchema>
export const groupSummarySchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  members: z.array(member),
  unread: z.int().nonnegative(),
  lastMessage: z.string(),
  lastAt: z.int().nonnegative(),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
})
export type GroupSummary = z.infer<typeof groupSummarySchema>
const listSchema = z.object({ groups: z.array(groupSummarySchema) })
const createdSchema = z.object({ group: groupSummarySchema, invite: z.string() })
const readSchema = z.object({ messages: z.array(groupMessageSchema) })
const okSchema = z.object({ ok: z.boolean() })
const renamedSchema = z.object({ group: groupSummarySchema })

async function request<T>(body: object, schema: z.ZodType<T>, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(12000)
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await postPersonal('groups', body, active)
  if (!response.ok) throw new Error('Groups unavailable')
  const value = schema.parse(await response.json())
  active.throwIfAborted()
  return value
}

export type NewGroupMember = { id: string; name: string; kind: 'human' | 'being' }

export async function listGroups(signal?: AbortSignal) {
  return (await request({ op: 'list' }, listSchema, signal)).groups
}
export function createGroup(title: string, members: NewGroupMember[]) {
  return request({ op: 'create', title, members }, createdSchema)
}
export async function readGroup(group: string, signal?: AbortSignal): Promise<SessionMessage[]> {
  return (await request({ op: 'read', group }, readSchema, signal)).messages
}
export async function sendGroup(group: string, text: string): Promise<boolean> {
  return (await request({ op: 'send', group, text }, okSchema)).ok
}
export async function renameGroup(group: string, title: string): Promise<GroupSummary> {
  return (await request({ op: 'rename', group, title }, renamedSchema)).group
}
export async function markReadGroup(group: string): Promise<boolean> {
  return (await request({ op: 'markRead', group }, okSchema)).ok
}

const HEX64 = /^[0-9a-f]{64}$/
export function parseGroupSession(id: string): string | undefined {
  if (!id.startsWith('group:')) return
  const group = id.slice(6)
  return HEX64.test(group) ? group : undefined
}
export function groupSessionSummary(group: GroupSummary): SessionSummary {
  return {
    id: 'group:' + group.id,
    kind: 'group',
    title: group.title,
    participants: group.members.map((member) => ({
      kind: member.kind === 'human' ? 'human' : 'agent',
      id: member.id,
      name: member.name,
      principalId: member.id,
    })),
    members: group.members.map((member) => ({
      actorId: member.id,
      role: member.role === 'observer' ? 'observer' : 'participant',
    })),
    lastMessage: group.lastMessage,
    unread: group.unread,
    status: 'idle',
  }
}
