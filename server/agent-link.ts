import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateProvider } from 'friday-being/client'

// Only fixed, local files can supply provider settings. Never evaluate a shell profile.
function read(path: string) {
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (!file) return
  if (
    !file.isFile() ||
    file.size > 65536 ||
    (process.getuid && (file.uid !== process.getuid() || file.mode & 0o022))
  )
    throw Error('Untrusted settings')
  return readFileSync(path, 'utf8')
}

function keychain(home: string, baseURL: string, apiKeyEnv: string) {
  const raw =
    read(join(home, '.friday', 'being', 'keychain.json')) ??
    read(join(home, '.friday-chat', 'agent-keychain.json'))
  if (!raw) return
  const binding = JSON.parse(raw)
  const { service, account } = binding
  if (
    binding.baseURL !== baseURL ||
    binding.apiKeyEnv !== apiKeyEnv ||
    typeof service !== 'string' ||
    !service ||
    typeof account !== 'string' ||
    !account
  )
    return
  return execFileSync(
    '/usr/bin/security',
    ['find-generic-password', '-s', service, '-a', account, '-w'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {},
      shell: false,
      timeout: 30000,
      maxBuffer: 16384,
    },
  ).replace(/\r?\n$/, '')
}

function providerSettings(home: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  const raw = read(join(home, '.friday', 'config.json'))
  const provider =
    raw === undefined
      ? {
          type: 'openai-compatible',
          baseURL: env.FRIDAY_BASE_URL,
          model: env.FRIDAY_MODEL,
          apiKeyEnv: 'FRIDAY_API_KEY',
        }
      : JSON.parse(raw).provider
  const { baseURL, model, apiKeyEnv } = provider
  if (
    provider.type !== 'openai-compatible' ||
    typeof baseURL !== 'string' ||
    typeof model !== 'string' ||
    typeof apiKeyEnv !== 'string' ||
    !/^[A-Za-z_][A-Za-z_0-9]*$/.test(apiKeyEnv) ||
    new URL(baseURL).hostname === 'gateway.example' ||
    model === 'your-model-id'
  )
    return
  // Apply the same provider rules as the chat bridge before requesting any Keychain access.
  validateProvider({ baseURL, model, apiKey: randomUUID() })
  let apiKey = env[apiKeyEnv]
  if (!apiKey && raw && platform === 'darwin') apiKey = keychain(home, baseURL, apiKeyEnv)
  if (
    !apiKey ||
    apiKey === env.FRIDAY_BODY_TOKEN ||
    !/^[!-~]+$/.test(apiKey) ||
    model.includes(apiKey) ||
    baseURL.includes(apiKey)
  )
    return
  const { stream, tokenParameter, timeoutMs } = provider
  return {
    baseURL: baseURL as string,
    model: model as string,
    apiKey,
    ...(stream !== undefined && { stream }),
    ...(tokenParameter !== undefined && { tokenParameter }),
    ...(timeoutMs !== undefined && { timeoutMs }),
  }
}

// A browser must redeem a short-lived ticket from the launcher. Store only the
// hash of its existing profile capability, never the ticket or provider key.
export function desktopLink(
  home: string,
  data: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
) {
  try {
    const settings = providerSettings(home, env, platform)
    if (!settings) return
    const { binding, ticket } = browserLink(data)
    return { agent: Object.assign(binding, settings), ticket }
  } catch {
    // Missing, invalid, or locked Agent settings must never block manual setup.
    return
  }
}

export function browserLink(data: string) {
  const path = join(data, 'agent-browser')
  const saved = read(path)
  let owner = saved && /^[a-f0-9]{64}$/.test(saved) ? saved : ''
  const ticket = randomUUID()
  const expires = Date.now() + 120000
  let used = false
  const binding = {
    get owner() {
      return owner
    },
    pair(browser: string, presented: string) {
      if (used || presented !== ticket || Date.now() >= expires) return
      const temp = path + '.' + randomUUID()
      try {
        writeFileSync(temp, browser, { mode: 0o600, flag: 'wx', flush: true })
        renameSync(temp, path)
      } finally {
        rmSync(temp, { force: true })
      }
      owner = browser
      used = true
    },
  }
  return { binding, ticket }
}
