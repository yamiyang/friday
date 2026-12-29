import { hexToBytes } from '@noble/hashes/utils.js'
import { generateSeedWords, privateKeyFromSeedWords, validateWords } from 'nostr-tools/nip06'
import * as nip19 from 'nostr-tools/nip19'
import * as nip49 from 'nostr-tools/nip49'
import { getPublicKey } from 'nostr-tools/pure'
import { FridayError } from './errors'

export interface Identity {
  readonly secretKey: Uint8Array
  readonly pubkey: string
  readonly npub: string
  readonly nsec: string
}

/** NIP-49 (scrypt + XChaCha20-Poly1305) passphrase protection. `logN` 16 ≈ 64 MiB / ~0.1–0.5 s. */
export function lockIdentity(identity: Identity, passphrase: string, logN = 16): string {
  return nip49.encrypt(identity.secretKey, passphrase.normalize('NFKC'), logN)
}

export function unlockIdentity(ncryptsec: string, passphrase: string): Identity {
  let secretKey: Uint8Array
  try {
    secretKey = nip49.decrypt(ncryptsec, passphrase.normalize('NFKC'))
  } catch {
    throw new FridayError('invalid_passphrase', 'Wrong passphrase or corrupted key')
  }
  return identityFromSecretKey(secretKey)
}

/** NIP-49 encryption of the recovery phrase (same scheme as the key, arbitrary-length payload). */
export function lockMnemonic(mnemonic: string, passphrase: string, logN = 16): string {
  return nip49.encrypt(new TextEncoder().encode(normalizeMnemonic(mnemonic)), passphrase.normalize('NFKC'), logN)
}

export function unlockMnemonic(ncryptwords: string, passphrase: string): string {
  try {
    return new TextDecoder().decode(nip49.decrypt(ncryptwords, passphrase.normalize('NFKC')))
  } catch {
    throw new FridayError('invalid_passphrase', 'Wrong passphrase or corrupted backup')
  }
}

export interface PubkeyRef {
  pubkey: string
  relays: string[]
}

export const HEX64 = /^[0-9a-f]{64}$/

export function identityFromSecretKey(secretKey: Uint8Array): Identity {
  let pubkey: string
  try {
    pubkey = getPublicKey(secretKey)
  } catch {
    throw new FridayError('invalid_key', 'Invalid secret key')
  }
  return { secretKey, pubkey, npub: nip19.npubEncode(pubkey), nsec: nip19.nsecEncode(secretKey) }
}

export function normalizeMnemonic(mnemonic: string): string {
  return mnemonic.trim().toLowerCase().split(/\s+/).join(' ')
}

export function identityFromMnemonic(mnemonic: string): Identity {
  const words = normalizeMnemonic(mnemonic)
  if (!validateWords(words)) throw new FridayError('invalid_mnemonic', 'Invalid recovery phrase')
  return identityFromSecretKey(privateKeyFromSeedWords(words))
}

/** Generates a new identity backed by a BIP-39 recovery phrase (NIP-06 derivation). */
export function createIdentity(): { identity: Identity; mnemonic: string } {
  const mnemonic = generateSeedWords()
  return { identity: identityFromMnemonic(mnemonic), mnemonic }
}

/** Imports an `nsec`, a 64-char hex secret key, or a recovery phrase. */
export function importIdentity(input: string): Identity {
  const value = input.trim()
  if (value.startsWith('nsec1')) {
    let data: Uint8Array
    try {
      data = nip19.decode(value as `nsec1${string}`).data
    } catch {
      throw new FridayError('invalid_key', 'Invalid nsec')
    }
    return identityFromSecretKey(data)
  }
  const lower = value.toLowerCase()
  if (HEX64.test(lower)) return identityFromSecretKey(hexToBytes(lower))
  return identityFromMnemonic(value)
}

const BECH32_PUBKEY = /(npub1|nprofile1)[02-9ac-hj-np-z]+/

/** Accepts npub / nprofile / hex, also embedded in `nostr:` URIs or invite links. */
export function parsePubkey(input: string): PubkeyRef {
  const value = input.trim()
  const lower = value.toLowerCase()
  if (HEX64.test(lower)) return { pubkey: lower, relays: [] }
  const match = BECH32_PUBKEY.exec(value)
  if (!match) throw new FridayError('invalid_pubkey', `Not a public key: ${input}`)
  let decoded: nip19.DecodedResult
  try {
    decoded = nip19.decode(match[0])
  } catch {
    throw new FridayError('invalid_pubkey', `Not a public key: ${input}`)
  }
  if (decoded.type === 'npub') return { pubkey: decoded.data, relays: [] }
  const profile = decoded.data as Required<nip19.ProfilePointer>
  return { pubkey: profile.pubkey, relays: profile.relays }
}

export function npubOf(pubkey: string): string {
  return nip19.npubEncode(pubkey)
}

/** Shareable pointer that also tells others which relays to reach you on. */
export function profileLink(pubkey: string, relays: string[]): string {
  return nip19.nprofileEncode({ pubkey, relays })
}

export interface ChatInvite {
  /** The person who shared the link: pubkey plus the relays to reach them on. */
  inviter: PubkeyRef
  /** The inviter's display name (untrusted, display only). */
  name: string
}

/**
 * `https://host/#/add?u=<nprofile>&n=<name>` — identity, relays and name all live in the link,
 * so the recipient clicks it and starts chatting with zero typing (beyond picking their own name).
 */
export function chatInviteLink(origin: string, pubkey: string, name: string, relays: string[]): string {
  const params = new URLSearchParams({ u: profileLink(pubkey, relays), n: name.slice(0, 64) })
  return `${origin.replace(/\/+$/, '')}/#/add?${params.toString()}`
}

/** Accepts a full URL, a bare `#/add?…` fragment or just the query string. Null when unusable. */
export function parseChatInvite(input: string): ChatInvite | null {
  const fragment = input.slice(input.indexOf('#') + 1).replace(/^\/+/, '')
  const query = (fragment.startsWith('add?') ? fragment.slice(4) : fragment).replace(/^\?/, '')
  if (!query.startsWith('u=')) return null
  const { u, n } = Object.fromEntries(new URLSearchParams(query)) as Record<string, string | null>
  if (!u) return null
  try {
    return { inviter: parsePubkey(u), name: (n ?? '').slice(0, 64) }
  } catch {
    return null
  }
}

export function shortKey(pubkey: string): string {
  const npub = npubOf(pubkey)
  return `${npub.slice(0, 10)}…${npub.slice(-4)}`
}
