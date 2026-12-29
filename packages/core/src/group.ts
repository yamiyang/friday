import { randomBytes } from '@noble/hashes/utils.js'
import * as nip19 from 'nostr-tools/nip19'
import { getPublicKey } from 'nostr-tools/pure'

/**
 * A group chat is just a shared key pair: every message is sealed by its author and gift-wrapped
 * to the group key, so anyone holding the secret can read the whole group (link = key).
 */
export interface GroupKey {
  pubkey: string
  secretKey: Uint8Array
  nsec: string
}

export function groupFromSecretKey(secretKey: Uint8Array): GroupKey {
  return { pubkey: getPublicKey(secretKey), secretKey, nsec: nip19.nsecEncode(secretKey) }
}

/** New group: 32 random bytes, encoded as an `nsec` inside the invite link. */
export function createGroup(): GroupKey {
  return groupFromSecretKey(randomBytes(32))
}

export interface GroupInvite {
  group: GroupKey
  /** Group name chosen by the creator (shown while joining and as the conversation title). */
  name: string
  relays: string[]
}

const RELAY_URL = /^wss?:\/\/.+/

/** `https://host/#/join?k=<group nsec>&n=<name>&r=<relays>` — the secret never leaves the fragment. */
export function groupInviteLink(origin: string, group: GroupKey, name: string, relays: string[]): string {
  const params = new URLSearchParams({
    k: nip19.nsecEncode(group.secretKey),
    n: name.slice(0, 64),
    r: relays.join(','),
  })
  return `${origin.replace(/\/+$/, '')}/#/join?${params.toString()}`
}

/** Accepts a full URL, a bare `#/join?…` fragment or just the query string. Null when unusable. */
export function parseGroupInvite(input: string): GroupInvite | null {
  const fragment = input.slice(input.indexOf('#') + 1).replace(/^\/+/, '')
  const query = (fragment.startsWith('join?') ? fragment.slice(5) : fragment).replace(/^\?/, '')
  if (!query.startsWith('k=')) return null
  const { k, n, r } = Object.fromEntries(new URLSearchParams(query)) as Record<string, string | null>
  if (!k?.startsWith('nsec1')) return null
  let secretKey: Uint8Array
  try {
    secretKey = nip19.decode(k as `nsec1${string}`).data as Uint8Array
  } catch {
    return null
  }
  const group = groupFromSecretKey(secretKey)
  return {
    group,
    name: (n ?? '').slice(0, 64),
    relays: (r ?? '').split(',').filter((url) => RELAY_URL.test(url)),
  }
}
