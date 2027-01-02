import type { StandardScheme } from '@kinyo/ui'
import type { Actor, SessionMember } from '@friday/schema'

/**
 * Friday Chat's own bubble palette. These are curated pastel tints rather than
 * Kinyo standards neutrals, so every actor in a multi-person session gets a
 * distinct bubble while text keeps strong contrast in both schemes.
 */
const LIGHT = [
  '#FDE2E4', // rose
  '#FFE8CC', // orange
  '#FFF3BF', // amber
  '#E6F4D7', // lime
  '#D8F3E6', // mint
  '#D9F2FA', // cyan
  '#E0E7FF', // blue
  '#F0E2FF', // purple
]
const DARK = [
  '#3D1F24', // rose
  '#3D2A18', // orange
  '#3A331A', // amber
  '#243A1F', // lime
  '#1E3A2C', // mint
  '#16363A', // cyan
  '#1E2A44', // blue
  '#2A2140', // purple
]

export const SENDER_COLOR_COUNT = 8

export function senderPalette(scheme: StandardScheme): string[] {
  return [...(scheme === 'dark' ? DARK : LIGHT)]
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
