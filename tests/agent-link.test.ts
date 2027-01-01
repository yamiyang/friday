import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { browserLink } from '../server/agent-link'

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'friday-launch-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

test('a short-lived single-use launch ticket pairs one browser hash and survives a restart without persisting secrets', () => {
  const first = browserLink(home)
  const owner = 'a'.repeat(64)
  const other = 'b'.repeat(64)
  first.binding.pair(owner, randomUUID())
  expect(first.binding.owner).toBe('')
  first.binding.pair(owner, first.ticket)
  expect(first.binding.owner).toBe(owner)
  first.binding.pair(other, first.ticket)
  expect(first.binding.owner).toBe(owner)
  const files = readdirSync(home)
  expect(files).toEqual(['agent-browser'])
  const file = join(home, files[0]!)
  expect(readFileSync(file, 'utf8')).toBe(owner)
  expect(statSync(file).mode & 0o777).toBe(0o600)
  const restart = browserLink(home)
  expect(restart.binding.owner).toBe(owner)
  expect(restart.ticket).not.toBe(first.ticket)
  restart.binding.pair(other, first.ticket)
  expect(restart.binding.owner).toBe(owner)
  restart.binding.pair(other, restart.ticket)
  expect(browserLink(home).binding.owner).toBe(other)
})
test('expired tickets and invalid saved hashes cannot authorize a browser', () => {
  writeFileSync(join(home, 'agent-browser'), 'invalid')
  const link = browserLink(home)
  expect(link.binding.owner).toBe('')
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121000)
  link.binding.pair('a'.repeat(64), link.ticket)
  expect(link.binding.owner).toBe('')
})
test('a failed atomic write never activates a new owner or leaves partial data', () => {
  const link = browserLink(home)
  mkdirSync(join(home, 'agent-browser'))
  expect(() => link.binding.pair('a'.repeat(64), link.ticket)).toThrow()
  expect(link.binding.owner).toBe('')
  expect(readdirSync(home)).toEqual(['agent-browser'])
})
test('an untrusted saved pairing file is refused', () => {
  writeFileSync(join(home, 'agent-browser'), 'a'.repeat(64))
  chmodSync(join(home, 'agent-browser'), 0o666)
  expect(() => browserLink(home)).toThrow('Untrusted settings')
  rmSync(join(home, 'agent-browser'))
  const target = join(home, 'target')
  writeFileSync(target, 'a'.repeat(64), { mode: 0o600 })
  symlinkSync(target, join(home, 'agent-browser'))
  expect(() => browserLink(home)).toThrow('Untrusted settings')
})
