import type { MessageContent } from '@friday/schema'
import { finalizeEvent, getEventHash, verifyEvent } from 'nostr-tools/pure'
import { FridayError } from './errors'
import type { Identity } from './identity'
import type { ChatMessage } from './message'

export const CONSENT_PART = 'x-friday-consent'
export const CONSENT_REPLY_PART = 'x-friday-consent-reply'
/** Ephemeral, so a relay never stores a signature that someone publishes by mistake. */
export const KIND_BODY_CONSENT = 27246

/** One exact action that the owner of a Body may allow. */
export interface Consent {
  id: string
  bodyId: string
  grantId: string
  tenant: string
  workspace: string
  principal: string
  session: string
  action: { name: string; args: Record<string, string> }
  /** Milliseconds. */
  expiresAt: number
}
export interface ConsentRequest {
  challenge: string
  /** Every identity that forwarded the request, oldest first. */
  path: string[]
}

const names = ['id', 'bodyId', 'grantId', 'tenant', 'workspace', 'principal', 'session'] as const
const isText = (value: unknown): value is string => typeof value === 'string'

/** Read a challenge for display. Anything the owner would not see makes it invalid. */
export function readConsent(challenge: string): Consent | undefined {
  try {
    const input = JSON.parse(challenge) as Consent
    const fields = names.map((name) => [name, input[name]] as const)
    const { action, expiresAt } = input
    const { name, args } = action
    const consent = { ...Object.fromEntries(fields), action: { name, args }, expiresAt } as Consent
    const exact = JSON.stringify({ type: 'friday-body-consent@1', ...consent }) === challenge
    const values = [name, ...fields.map(([, value]) => value), ...Object.values(args)]
    if (exact && !Array.isArray(args) && Number.isSafeInteger(expiresAt) && values.every(isText))
      return consent
  } catch {
    // Incomplete fields and malformed text are both unreadable.
  }
  return undefined
}

const template = (challenge: string) => ({
  kind: KIND_BODY_CONSENT,
  created_at: 0,
  tags: [],
  content: challenge,
})
export function signConsent(identity: Identity, challenge: string): string {
  return finalizeEvent(template(challenge), identity.secretKey).sig
}
export function verifyConsent(pubkey: string, challenge: string, signature: string): boolean {
  try {
    const event = { ...template(challenge), pubkey }
    return verifyEvent({ ...event, id: getEventHash(event), sig: signature })
  } catch {
    return false
  }
}

/** Clients without the consent card still show who asks for what. */
export function consentRequest(challenge: string, path: string[]): MessageContent {
  const consent = readConsent(challenge)
  if (!consent) throw new FridayError('invalid_message', 'Invalid consent request')
  return {
    text: `${consent.principal} 请求执行 ${consent.action.name}，需要你的授权。请在支持授权的 Friday Chat 中处理。`,
    parts: [{ type: CONSENT_PART, data: { challenge, path } }],
  }
}
/** Leave the signature out to refuse. */
export function consentAnswer(signature?: string): MessageContent {
  return {
    text: signature ? '已同意' : '已拒绝',
    parts: [{ type: CONSENT_REPLY_PART, data: { signature } }],
  }
}

function dataOf({ parts }: Pick<ChatMessage, 'parts'>, type: string) {
  const part = parts?.find((item) => item.type === type) as { data?: unknown } | undefined
  return part?.data as Record<string, unknown> | undefined
}
export function readRequest(message: Pick<ChatMessage, 'parts'>): ConsentRequest | undefined {
  const { challenge, path } = dataOf(message, CONSENT_PART) ?? {}
  if (!isText(challenge) || !readConsent(challenge)) return undefined
  if (!Array.isArray(path) || !path.every(isText)) return undefined
  return { challenge, path }
}
export function readAnswer(
  message: Pick<ChatMessage, 'parts'>,
): { signature?: string } | undefined {
  const data = dataOf(message, CONSENT_REPLY_PART)
  if (!data) return undefined
  const { signature } = data
  if (signature === undefined) return {}
  return isText(signature) && /^[0-9a-f]{128}$/.test(signature) ? { signature } : undefined
}
