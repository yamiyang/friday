import { KIND_GIFT_WRAP } from '@friday/schema'
import type { Filter } from 'nostr-tools/filter'
import type { NostrEvent } from 'nostr-tools/pure'
import { z } from 'zod'

const hex = (len: number) => z.string().regex(new RegExp(`^[0-9a-f]{${len}}$`))

export const EventShape = z.object({
  id: hex(64),
  pubkey: hex(64),
  sig: hex(128),
  kind: z.number().int().min(0).max(65535),
  created_at: z.number().int().min(0),
  tags: z.array(z.array(z.string()).max(64)).max(2000),
  content: z.string(),
})

const TAG_FILTER = /^#[a-zA-Z]$/

export const FilterShape = z
  .object({
    ids: z.array(hex(64)).max(1000).optional(),
    authors: z.array(hex(64)).max(1000).optional(),
    kinds: z.array(z.number().int().min(0).max(65535)).max(100).optional(),
    since: z.number().int().optional(),
    until: z.number().int().optional(),
    fridayAfter: hex(64).optional(),
    limit: z.number().int().min(0).optional(),
  })
  .catchall(z.unknown())
  .superRefine((filter, ctx) => {
    for (const [key, value] of Object.entries(filter)) {
      if (!key.startsWith('#')) continue
      const ok = TAG_FILTER.test(key) && Array.isArray(value) && value.length <= 1000 && value.every((v) => typeof v === 'string')
      if (!ok) ctx.addIssue({ code: 'custom', message: `bad tag filter ${key}` })
    }
  })

export function isEvent(value: unknown): value is NostrEvent {
  return EventShape.safeParse(value).success
}

export function isFilter(value: unknown): value is Filter {
  return FilterShape.safeParse(value).success
}

/** Gift wraps (NIP-59) are only served to an authenticated recipient. */
export function canRead(event: NostrEvent, authed: ReadonlySet<string>): boolean {
  if (event.kind !== KIND_GIFT_WRAP) return true
  return event.tags.some((t) => t[0] === 'p' && authed.has(t[1] as string))
}

export function wantsGiftWraps(filters: Filter[]): boolean {
  return filters.some((f) => f.kinds?.includes(KIND_GIFT_WRAP))
}

export function sameRelay(a: string, b: string): boolean {
  try {
    return new URL(a).host === new URL(b).host
  } catch {
    return false
  }
}

export function tagValue(event: NostrEvent, name: string): string | undefined {
  return event.tags.find((t) => t[0] === name)?.[1]
}

export class TokenBucket {
  readonly #capacity: number
  readonly #perMs: number
  readonly #now: () => number
  #tokens: number
  #last: number

  constructor(perMinute: number, now: () => number = Date.now) {
    this.#capacity = perMinute
    this.#perMs = perMinute / 60_000
    this.#now = now
    this.#tokens = perMinute
    this.#last = now()
  }

  take(): boolean {
    const now = this.#now()
    this.#tokens = Math.min(this.#capacity, this.#tokens + (now - this.#last) * this.#perMs)
    this.#last = now
    if (this.#tokens < 1) return false
    this.#tokens -= 1
    return true
  }
}
