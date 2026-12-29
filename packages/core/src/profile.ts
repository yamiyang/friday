/** Public 128-bit random entropy. Not a key, credential or authentication input. */
export function createUserSeed(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let number = 0n
  for (const byte of bytes) number = (number << 8n) | BigInt(byte)
  return (number || 1n).toString()
}
