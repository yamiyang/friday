import { KIND_GIFT_WRAP, KIND_SEAL, type MessageContent, parseMessageContent } from '@friday/schema'
import * as nip44 from 'nostr-tools/nip44'
import { createRumor, createSeal, createWrap } from 'nostr-tools/nip59'
import { getEventHash, getPublicKey, type NostrEvent, verifyEvent } from 'nostr-tools/pure'
import { FridayError } from './errors'
import { validDeviceControlRumor } from './device-control'
import type { Identity } from './identity'
import { buildRumor, type ChatMessage, type Rumor, rumorToMessage } from './message'

export const MAX_WRAP_CONTENT = 256 * 1024

export interface SealedMessage {
  message: ChatMessage
  /** One gift wrap per recipient, plus one addressed to the author (multi-device copy). */
  wraps: { recipient: string; event: NostrEvent }[]
}

/** NIP-17: rumor (unsigned kind 14) → seal (kind 13, signed by author) → gift wrap (kind 1059, ephemeral key). */
export function sealMessage(
  identity: Identity,
  recipients: string[],
  content: MessageContent,
  opts: { createdAt: number; replyTo?: string; session?: { id: string; name?: string } },
): SealedMessage {
  const parsed = parseMessageContent(content)
  if (!parsed.ok) throw new FridayError('invalid_message', parsed.error)
  const others = [...new Set(recipients)].filter((p) => p !== identity.pubkey)
  if (others.length === 0) throw new FridayError('no_recipients', 'Message needs at least one recipient')
  const rumor = createRumor(
    buildRumor(identity.pubkey, others, parsed.value, {
      createdAt: opts.createdAt,
      replyTo: opts.replyTo,
      ...(opts.session && { sessionId: opts.session.id, sessionName: opts.session.name }),
    }),
    identity.secretKey,
  ) as Rumor
  const wraps = [...others, identity.pubkey].map((recipient) => ({
    recipient,
    event: createWrap(createSeal(rumor, identity.secretKey, recipient), recipient),
  }))
  const message = rumorToMessage(rumor)
  if (!message || !validDeviceControlRumor(rumor, message)) throw new FridayError('invalid_message', 'Invalid encrypted control envelope')
  return { message, wraps }
}

/**
 * Group chat: the rumor is sealed by the author (so everyone can verify who wrote it) but
 * gift-wrapped only once, to the shared group key. Whoever holds the group secret can open it.
 */
export function sealGroupMessage(
  identity: Identity,
  group: string,
  name: string,
  content: MessageContent,
  opts: { createdAt: number; replyTo?: string; session?: { id: string; name?: string } },
): SealedMessage {
  const parsed = parseMessageContent(content)
  if (!parsed.ok) throw new FridayError('invalid_message', parsed.error)
  if (group === identity.pubkey) throw new FridayError('invalid_key', 'Group key cannot be your own identity')
  const rumor = createRumor(
    buildRumor(identity.pubkey, [group], parsed.value, {
      createdAt: opts.createdAt,
      replyTo: opts.replyTo,
      group,
      name: name.slice(0, 64),
      ...(opts.session && { sessionId: opts.session.id, sessionName: opts.session.name }),
    }),
    identity.secretKey,
  ) as Rumor
  const message = rumorToMessage(rumor)
  if (!validDeviceControlRumor(rumor, message)) throw new FridayError('invalid_message', 'Invalid encrypted control envelope')
  return {
    message: message as ChatMessage,
    wraps: [{ recipient: group, event: createWrap(createSeal(rumor, identity.secretKey, group), group) }],
  }
}

function openWith(secretKey: Uint8Array, wrap: NostrEvent, group?: string): ChatMessage | null {
  try {
    if (wrap.kind !== KIND_GIFT_WRAP || wrap.content.length > MAX_WRAP_CONTENT || !verifyEvent(wrap)) return null
    const seal = JSON.parse(nip44.decrypt(wrap.content, nip44.getConversationKey(secretKey, wrap.pubkey)))
    if (seal.kind !== KIND_SEAL || !verifyEvent(seal)) return null
    const rumor = JSON.parse(nip44.decrypt(seal.content, nip44.getConversationKey(secretKey, seal.pubkey))) as Rumor
    if (rumor.pubkey !== seal.pubkey || getEventHash(rumor) !== rumor.id) return null
    const message = rumorToMessage(rumor)
    if (!validDeviceControlRumor(rumor, message)) return null
    const recipient = getPublicKey(secretKey)
    if (group !== undefined && group !== recipient) return null
    if (!message || message.group !== group) return null
    return message.participants.includes(recipient) ? message : null
  } catch {
    return null
  }
}

/**
 * Opens a gift wrap addressed to `identity`. Returns null for anything that is not an authentic
 * chat message: bad signatures, sender impersonation (seal signer ≠ rumor author), tampered ids,
 * other kinds, or messages that do not include us as a participant.
 */
export function openWrap(identity: Identity, wrap: NostrEvent): ChatMessage | null {
  return openWith(identity.secretKey, wrap)
}

/** Tries each key; group keys must explicitly designate their expected group pubkey. */
export function openWrapAs(keys: readonly { secretKey: Uint8Array; group?: string }[], wrap: NostrEvent): ChatMessage | null {
  for (const key of keys) {
    const message = openWith(key.secretKey, wrap, key.group)
    if (message) return message
  }
  return null
}
