import { execFileSync } from 'node:child_process'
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
import { desktopLink } from '../server/agent-link'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))
const security = vi.mocked(execFileSync)
const apiKey = randomUUID()
const baseURL = 'https://provider.invalid/v1'
const model = 'test-model'
const provider = { type: 'openai-compatible', baseURL, model, apiKeyEnv: 'FRIDAY_API_KEY' }
const binding = {
  baseURL,
  apiKeyEnv: 'FRIDAY_API_KEY',
  service: 'org.example.agent',
  account: 'example',
}
let home: string, data: string, config: string, metadata: string
function save(path: string, value: unknown) {
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 })
}
function profile(override = {}) {
  save(config, { provider: { ...provider, ...override }, hands: { type: 'mock' } })
}
function launch(
  env: NodeJS.ProcessEnv = { FRIDAY_API_KEY: apiKey },
  platform: NodeJS.Platform = 'darwin',
) {
  return desktopLink(home, data, env, platform)
}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'friday-launch-'))
  mkdirSync(join(home, '.friday'))
  mkdirSync(join(home, '.friday-chat'))
  data = join(home, 'portable')
  mkdirSync(data)
  config = join(home, '.friday', 'config.json')
  metadata = join(home, '.friday-chat', 'agent-keychain.json')
  security.mockReset()
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

test('resolves only CLI provider fields with the declared environment variable, leaving the original untouched', () => {
  profile({ apiKeyEnv: 'CUSTOM_PROVIDER_KEY' })
  const before = readFileSync(config)
  const link = launch({
    CUSTOM_PROVIDER_KEY: apiKey,
    FRIDAY_API_KEY: 'other',
    FRIDAY_MODEL: 'other',
    FRIDAY_BASE_URL: 'https://elsewhere.invalid',
    FRIDAY_WORKSPACE: '/',
    FRIDAY_BODY_EXEC: '1',
  })!
  expect(link.agent).toMatchObject({ apiKey, baseURL, model, owner: '' })
  expect(Object.keys(link.agent).sort()).toEqual(['apiKey', 'baseURL', 'model', 'owner', 'pair'])
  expect(link.ticket).toMatch(/^[a-f0-9-]{36}$/)
  expect(readFileSync(config)).toEqual(before)
  expect(readdirSync(data)).toEqual([])
  expect(security).not.toHaveBeenCalled()
})

test('honors the CLI environment-only setup when there is no profile', () => {
  expect(launch()).toBeUndefined()
  expect(
    launch({ FRIDAY_BASE_URL: baseURL, FRIDAY_MODEL: model, FRIDAY_API_KEY: apiKey }, 'linux')
      ?.agent,
  ).toMatchObject({ baseURL, model, apiKey })
  expect(security).not.toHaveBeenCalled()
})

test('falls back to manual setup for unreadable, oversized, symlinked or writable-by-others files', () => {
  writeFileSync(config, '{')
  expect(launch()).toBeUndefined()
  writeFileSync(config, ' '.repeat(65537))
  expect(launch()).toBeUndefined()
  profile()
  chmodSync(config, 0o666)
  expect(launch()).toBeUndefined()
  rmSync(config)
  save(metadata, { provider })
  symlinkSync(metadata, config)
  expect(launch()).toBeUndefined()
})
test.each([
  { type: 'other' },
  { apiKeyEnv: '1INVALID' },
  { apiKeyEnv: null },
  { baseURL: 7 },
  { model: null },
  { baseURL: 'https://gateway.example/v1' },
  { model: 'your-model-id' },
  { baseURL: 'http://remote.invalid/v1' },
  { model: apiKey },
  { baseURL: baseURL + '/' + apiKey },
  { baseURL: 'https://user:secret@remote.invalid' },
])('skips an invalid profile without sending a request (%#)', (override) => {
  profile(override)
  expect(launch()).toBeUndefined()
  expect(security).not.toHaveBeenCalled()
})
test('never resolves an unrelated environment secret or body token on fallback', () => {
  profile({ apiKeyEnv: 'OTHER_KEY' })
  expect(launch()).toBeUndefined()
  expect(launch({ OTHER_KEY: apiKey, FRIDAY_BODY_TOKEN: apiKey })).toBeUndefined()
  expect(launch({ OTHER_KEY: 'invalid key' })).toBeUndefined()
  profile()
  expect(launch({}, 'linux')).toBeUndefined()
  expect(launch({})).toBeUndefined()
  expect(security).not.toHaveBeenCalled()
})
test('a pinned macOS binding resolves a Keychain item without a shell or inherited environment', () => {
  profile()
  save(metadata, binding)
  security.mockReturnValue(apiKey + '\n')
  expect(launch({})?.agent).toMatchObject({ baseURL, model, apiKey })
  expect(security).toHaveBeenCalledExactlyOnceWith(
    '/usr/bin/security',
    ['find-generic-password', '-s', binding.service, '-a', binding.account, '-w'],
    expect.objectContaining({
      shell: false,
      env: {},
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: expect.any(Number),
    }),
  )
  expect(launch({ FRIDAY_API_KEY: 'explicit' })?.agent.apiKey).toBe('explicit')
  expect(launch({}, 'linux')).toBeUndefined()
  expect(security).toHaveBeenCalledTimes(1)
})
test.each([
  { baseURL: baseURL + '/' },
  { apiKeyEnv: 'OTHER' },
  { service: undefined },
  { account: 42 },
  { service: '' },
  { account: '' },
])('does not look up a mismatched or incomplete Keychain binding (%#)', (override) => {
  profile()
  save(metadata, { ...binding, ...override })
  expect(launch({})).toBeUndefined()
  expect(security).not.toHaveBeenCalled()
})
test('cannot use a local Keychain binding when the profile is absent or access is denied', () => {
  save(metadata, binding)
  expect(launch({ FRIDAY_BASE_URL: baseURL, FRIDAY_MODEL: model })).toBeUndefined()
  expect(security).not.toHaveBeenCalled()
  profile()
  security.mockImplementation(() => {
    throw Error('denied')
  })
  expect(launch({})).toBeUndefined()
  expect(security).toHaveBeenCalledOnce()
})

test('a short-lived single-use launch ticket pairs one browser hash and survives a restart without persisting secrets', () => {
  profile()
  const first = launch()!
  const owner = 'a'.repeat(64)
  const other = 'b'.repeat(64)
  first.agent.pair(owner, randomUUID())
  expect(first.agent.owner).toBe('')
  first.agent.pair(owner, first.ticket)
  expect(first.agent.owner).toBe(owner)
  first.agent.pair(other, first.ticket)
  expect(first.agent.owner).toBe(owner)
  const files = readdirSync(data)
  expect(files).toEqual(['agent-browser'])
  const file = join(data, files[0]!)
  expect(readFileSync(file, 'utf8')).toBe(owner)
  expect(statSync(file).mode & 0o777).toBe(0o600)
  const restart = launch()!
  expect(restart.agent.owner).toBe(owner)
  expect(restart.ticket).not.toBe(first.ticket)
  restart.agent.pair(other, first.ticket)
  expect(restart.agent.owner).toBe(owner)
  restart.agent.pair(other, restart.ticket)
  expect(launch()!.agent.owner).toBe(other)
})
test('expired tickets and invalid saved hashes cannot authorize a browser', () => {
  profile()
  writeFileSync(join(data, 'agent-browser'), 'invalid')
  const link = launch()!
  expect(link.agent.owner).toBe('')
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121000)
  link.agent.pair('a'.repeat(64), link.ticket)
  expect(link.agent.owner).toBe('')
})
test('a failed atomic write never activates a new owner or leaves partial data', () => {
  profile()
  const link = launch()!
  mkdirSync(join(data, 'agent-browser'))
  expect(() => link.agent.pair('a'.repeat(64), link.ticket)).toThrow()
  expect(link.agent.owner).toBe('')
  expect(readdirSync(data)).toEqual(['agent-browser'])
})

test('untrusted profile ownership cannot redirect a configured environment credential', () => {
  profile()
  vi.spyOn(process, 'getuid').mockReturnValue(99999999)
  expect(launch()).toBeUndefined()
})

test('validates the endpoint before a matching credential lookup', () => {
  const bad = 'http://example.invalid'
  profile({ baseURL: bad })
  save(metadata, { ...binding, baseURL: bad })
  expect(launch({})).toBeUndefined()
  expect(security).not.toHaveBeenCalled()
})

test('uses the native Being keychain binding before the old Chat binding', () => {
  profile()
  mkdirSync(join(home, '.friday', 'being'))
  save(join(home, '.friday', 'being', 'keychain.json'), binding)
  save(metadata, { ...binding, baseURL: 'https://other.invalid' })
  security.mockReturnValue(apiKey + '\n')
  expect(launch({})?.agent.apiKey).toBe(apiKey)
})

test('inherits compatible model transport preferences without loading host options', () => {
  profile({ stream: false, tokenParameter: 'max_tokens', timeoutMs: 12345, workspace: 'private' })
  const settings = launch()!.agent
  expect(settings).toMatchObject({ stream: false, tokenParameter: 'max_tokens', timeoutMs: 12345 })
  expect(settings).not.toHaveProperty('workspace')
})
