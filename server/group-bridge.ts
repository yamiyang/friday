import { randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Stable local bearer secret shared with the companion Being group plugin (0600 file). */
export function groupBridgeSecret(home: string): string {
  const path = join(home, 'group-bridge.secret')
  if (lstatSync(path, { throwIfNoEntry: false })) {
    chmodSync(path, 0o600)
    return readFileSync(path, 'utf8').trim()
  }
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const value = randomBytes(32).toString('base64url')
  writeFileSync(path, value, { mode: 0o600 })
  chmodSync(path, 0o600)
  return value
}
