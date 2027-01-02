import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { groupBridgeSecret } from '../server/group-bridge'

const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true })
})

test('creates a private 0600 group bridge secret once and reuses it', () => {
  const home = mkdtempSync(join(tmpdir(), 'friday-bridge-'))
  roots.push(home)
  const first = groupBridgeSecret(home)
  expect(first).toMatch(/^[A-Za-z0-9_-]{32,}$/)
  const path = join(home, 'group-bridge.secret')
  expect(statSync(path).mode & 0o777).toBe(0o600)
  chmodSync(path, 0o644)
  expect(groupBridgeSecret(home)).toBe(first)
  expect(statSync(path).mode & 0o777).toBe(0o600)
  writeFileSync(path, 'manual-secret-value-with-enough-characters\n', { mode: 0o644 })
  expect(groupBridgeSecret(home)).toBe('manual-secret-value-with-enough-characters')
  expect(statSync(path).mode & 0o777).toBe(0o600)
})
