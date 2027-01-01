import { z } from 'zod'
import { FRIDAY_PROTOCOL_VERSION } from './kinds'
import { parseUi, UiNodeSchema } from './ui'

export type TurnIds = {
  turnId: string
  userId: string
  messageId: string
  createdAt: number
}

export type ChatMessage = {
  id: string
  turnId: string
  sessionId: string
  senderId: string
  content: string
  status: 'running' | 'waiting' | 'completed' | 'failed' | 'stopped'
  createdAt: number
  error?: string
  errorText?: string
  retry?: true
  resume?: string
  parts?: Part[]
}

export const MAX_TEXT_LENGTH = 64_000
export const MAX_SYSTEM_LENGTH = 8_000
/** Additive ephemeral system-role configuration, never a replacement for host safety rules. */
export const AgentSystemSchema = z.object({ v: z.literal(1), text: z.string().max(MAX_SYSTEM_LENGTH) }).strict()
export type AgentSystem = z.infer<typeof AgentSystemSchema>
export const AgentCapabilitySchema = z.object({
  v: z.literal(1), nonce: z.string().regex(/^[a-f0-9]{32}$/),
  system: z.enum(['channel_prompt-v1', 'unsupported']).optional(),
}).strict()
export const MAX_PARTS = 16
export const MAX_PARTS_BYTES = 32_000

/** A client-encrypted image stored by the Chat service. */
export const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const
export const ImagePartSchema = z
  .object({
    type: z.literal('x-image'),
    id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
    key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    iv: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
    mime: z.enum(IMAGE_MIMES),
    width: z.number().int().positive().max(8192),
    height: z.number().int().positive().max(8192),
  })
  .strict()
export type ImagePart = z.infer<typeof ImagePartSchema>
export const CardPartSchema = z.object({ type: z.literal('card'), ui: UiNodeSchema })
export const StatusPartSchema = z.object({
  type: z.literal('status'),
  state: z.enum(['thinking', 'running', 'done', 'error']),
  detail: z.string().max(500).optional(),
})
/**
 * Sent once by an agent to claim a one-time pairing code that its owner generated in the app.
 * Clients that know the code add the sender as an agent contact; everyone else ignores it.
 */
export const PairPartSchema = z.object({
  type: z.literal('pair'),
  code: z.string().regex(/^[A-Z2-7-]{8,64}$/),
  name: z.string().min(1).max(64),
  platform: z.string().regex(/^[a-z0-9-]{1,32}$/),
})
export type PairPart = z.infer<typeof PairPartSchema>
/** Plugin-defined part, e.g. `x-vote` or `x-vote@plugin.id`. Rendered by the owning plugin. */
export const CustomPartSchema = z
  .object({
    type: z.string().regex(/^x-[a-z0-9-]{1,32}(@[a-z0-9.-]{1,64})?$/),
    data: z.unknown(),
  })
  .refine((part) => part.type !== 'x-image', { message: 'x-image requires image fields' })
export const PartSchema = z.union([
  CardPartSchema,
  StatusPartSchema,
  PairPartSchema,
  ImagePartSchema,
  CustomPartSchema,
])
export type Part = z.infer<typeof PartSchema>

export const MessageContentSchema = z.object({
  text: z.string().max(MAX_TEXT_LENGTH),
  system: AgentSystemSchema.optional(),
  parts: z.array(PartSchema).max(MAX_PARTS).optional(),
})
export type MessageContent = z.infer<typeof MessageContentSchema>

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

export function parseMessageContent(input: unknown): Result<MessageContent> {
  const parsed = MessageContentSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: parsed.error.message }
  const content = parsed.data
  if (content.parts) {
    if (JSON.stringify(content.parts).length > MAX_PARTS_BYTES) return { ok: false, error: 'parts too large' }
    for (const part of content.parts) {
      if (part.type !== 'card') continue
      const ui = parseUi((part as { ui: unknown }).ui)
      if (!ui.ok) return { ok: false, error: ui.error }
    }
  }
  if (content.text.trim() === '' && !content.parts?.length) return { ok: false, error: 'empty message' }
  return { ok: true, value: content }
}

export function encodeFridayTag(parts: Part[]): string {
  return JSON.stringify({ v: FRIDAY_PROTOCOL_VERSION, parts })
}

/** Returns validated parts, or undefined when the tag is missing/unknown/invalid (message still shows its text). */
export function decodeFridayTag(raw: string | undefined): Part[] | undefined {
  if (raw === undefined || raw.length > MAX_PARTS_BYTES + 64) return undefined
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return undefined
  }
  const envelope = z.object({ v: z.literal(FRIDAY_PROTOCOL_VERSION), parts: z.array(z.unknown()) }).safeParse(data)
  if (!envelope.success) return undefined
  const content = parseMessageContent({ text: 'x', parts: envelope.data.parts })
  return content.ok ? content.value.parts : undefined
}
