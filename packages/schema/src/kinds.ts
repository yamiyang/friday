export const KIND_METADATA = 0
export const KIND_SEAL = 13
export const KIND_CHAT = 14
export const KIND_GIFT_WRAP = 1059
export const KIND_CLIENT_AUTH = 22242
/** Replaceable application data. A relay keeps only the newest event of each author and `d` tag. */
export const KIND_APP_DATA = 30078

/** Tag name carrying Friday structured parts on a NIP-17 chat rumor. */
export const FRIDAY_TAG = 'friday'
export const FRIDAY_PROTOCOL_VERSION = 1

export function isEphemeralKind(kind: number): boolean {
  return kind >= 20000 && kind < 30000
}

export function isReplaceableKind(kind: number): boolean {
  return kind === 0 || kind === 3 || (kind >= 10000 && kind < 20000)
}

export function isAddressableKind(kind: number): boolean {
  return kind >= 30000 && kind < 40000
}
