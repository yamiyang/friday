import { z } from 'zod'
/** A person or Being taking part in a conversation. */
export const ActorSchema = z.object({
  kind: z.enum(['human', 'agent']),
  id: z.string().min(1),
  name: z.string(),
  principalId: z.string().min(1),
})
export type Actor = z.infer<typeof ActorSchema>

export const SessionMemberSchema = z.object({
  actorId: z.string().min(1),
  role: z.enum(['participant', 'observer']),
})
export type SessionMember = z.infer<typeof SessionMemberSchema>

export const SessionScheduleSchema = z.object({
  nextCheckAt: z.number().int().nonnegative().optional(),
  interest: z.number().optional(),
  relevance: z.number().optional(),
})

/** One row in the generic session list, matching Being's normalized session shape. */
export const SessionSummarySchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['human', 'a2a', 'group']),
  title: z.string(),
  goal: z.string().optional(),
  participants: z.array(ActorSchema),
  members: z.array(SessionMemberSchema).default([]),
  lastMessage: z.string(),
  unread: z.number().int().nonnegative(),
  status: z.enum(['idle', 'running', 'stopped']),
  nextCheckAt: z.number().int().nonnegative().optional(),
  interest: z.number().optional(),
  relevance: z.number().optional(),
  schedule: SessionScheduleSchema.optional(),
})
export type SessionSummary = z.infer<typeof SessionSummarySchema>

/** A normalized transcript message, independent of transport or protocol. */
export const SessionMessageSchema = z.object({
  id: z.string().min(1),
  senderId: z.string().min(1),
  senderName: z.string(),
  senderKind: z.enum(['human', 'agent']),
  role: z.enum(['user', 'assistant', 'tool']),
  text: z.string(),
  parts: z.array(z.unknown()).optional(),
  to: z.string().min(1).optional(),
  at: z.number().int().nonnegative(),
})
export type SessionMessage = z.infer<typeof SessionMessageSchema>
