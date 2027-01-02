import { standardColor, type StandardScheme } from '@kinyo/ui'
import type { Actor, SessionMember } from '@friday/schema'

const LIGHT = ['accentSoft','selected','code','inlineCode','subtle','hover','neutral.100','neutral.200'] as const
const DARK = ['accentSoft','selected','code','inlineCode','surface','hover','neutral.800','neutral.700'] as const

export const SENDER_COLOR_COUNT = 8

export function senderPalette(scheme: StandardScheme): string[] {
  return (scheme === 'dark' ? DARK : LIGHT).map((token) => standardColor(token, scheme))
}

export function hashActor(actorId: string): number {
  let hash = 2166136261
  for (let i = 0; i < actorId.length; i++) {
    hash ^= actorId.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/** Deterministic per-session colors: stable actor hash with sorted-actor collision probing. */
export function sessionColors(actorIds: readonly string[], scheme: StandardScheme): Map<string, string> {
  const palette = senderPalette(scheme)
  const actors = [...new Set(actorIds)].sort()
  const used = new Set<number>()
  const colors = new Map<string, string>()
  for (const actor of actors) {
    const base = hashActor(actor) % SENDER_COLOR_COUNT
    let index = base
    for (let step = 0; step < SENDER_COLOR_COUNT; step++) {
      const candidate = (base + step) % SENDER_COLOR_COUNT
      if (!used.has(candidate)) {
        index = candidate
        break
      }
    }
    used.add(index)
    colors.set(actor, palette[index]!)
  }
  return colors
}

/** A user sees a sender label only when more than one other actor is in the session. */
export function showSenderFor(
  participants: readonly Pick<Actor, 'id'>[],
  members: readonly SessionMember[] = [],
  selfIds: readonly string[] = ['self', 'owner'],
): boolean {
  const excluded = new Set(selfIds)
  const others = new Set<string>()
  for (const actor of participants) if (!excluded.has(actor.id)) others.add(actor.id)
  for (const member of members) if (!excluded.has(member.actorId)) others.add(member.actorId)
  return others.size > 1
}
