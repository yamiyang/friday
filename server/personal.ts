import {
  createHash,
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import { bridgeSettings, createBridge, readBody, reply, uuid } from '../apps/bridge/src/index'

type Friend = { id: string; name: string; gender: string; persona: string }
type Model = { baseURL: string; model: string; apiKey: string }
type Profile = { model: Model | null; friends: Friend[]; detached?: boolean }
type LinkedAgent = Readonly<Model> & {
  readonly owner: string
  pair?(owner: string, ticket: string): void
}
type Launch = { host: string; port: number; origin: string; db: string; managed: boolean }
export type PersonalOptions = { transport?: typeof fetch; maxBridges?: number; agent?: LinkedAgent }
const maxBody = 256 * 1024

// Forward just the selected model. Never inherit the Agent workspace or host tools.
function environment(model: Model, token: string, origin: string) {
  return {
    FRIDAY_BASE_URL: model.baseURL,
    FRIDAY_MODEL: model.model,
    FRIDAY_API_KEY: model.apiKey,
    FRIDAY_CHAT_TOKEN: token,
    FRIDAY_CHAT_ORIGIN: origin,
  }
}

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid profile')
}
function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value))
  check(Object.keys(value).every((key) => keys.includes(key)))
}
function text(value: unknown, limit: number): string {
  check(typeof value === 'string' && value.length <= limit)
  return value
}
function parseFriends(input: unknown): Friend[] {
  check(Array.isArray(input) && input.length <= 20)
  const seen = new Set<string>()
  return input.map((value) => {
    fields(value, ['id', 'name', 'gender', 'persona'])
    check(uuid(value.id))
    const id = value.id.toLowerCase()
    const name = text(value.name, 40).trim()
    check(name && !seen.has(id))
    seen.add(id)
    return { id, name, gender: text(value.gender, 20), persona: text(value.persona, 2000) }
  })
}
function change(
  profile: Profile,
  action: string,
  input: Record<string, unknown>,
  token: string,
  origin: string,
): Profile {
  if (action === 'model') {
    fields(input, ['model', 'baseURL', 'apiKey'])
    const baseURL = text(input.baseURL, 2048)
    const model = text(input.model, 256)
    check(baseURL.trim() === baseURL)
    const supplied = input.apiKey === undefined ? '' : text(input.apiKey, 8192)
    const apiKey = supplied.trim()
      ? supplied
      : profile.model?.baseURL === baseURL
        ? profile.model.apiKey
        : ''
    const next = { model, baseURL, apiKey }
    bridgeSettings(environment(next, token, origin))
    return { ...profile, model: next }
  }
  if (action === 'friends') {
    fields(input, ['friends'])
    return { ...profile, friends: parseFriends(input.friends) }
  }
  fields(input, [])
  if (action === 'state') return profile
  return { model: null, friends: profile.friends, detached: action === 'reset' }
}

// Resolve a read-only fallback separately from the profile used for edits and storage.
function activeModel(profile: Profile, agent: LinkedAgent | undefined): Model | null {
  return profile.model ?? (profile.detached ? null : (agent ?? null))
}

function directoryFor(db: string) {
  const directory = join(dirname(db), 'personal')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (!lstatSync(directory).isDirectory()) throw Error('Invalid personal profile directory')
  chmodSync(directory, 0o700)
  return directory
}

// Only the browser holds the random capability. A copied profile is not a usable model key.
function storage(directory: string, token: string) {
  const owner = createHash('sha256').update(token).digest('hex')
  const key = Buffer.from(hkdfSync('sha256', token, 'Friday Chat', 'personal profile v1', 32))
  const path = join(directory, owner + '.bin')
  function load(): Profile {
    const file = lstatSync(path, { throwIfNoEntry: false })
    if (!file) return { model: null, friends: [] }
    if (!file.isFile() || file.nlink !== 1 || file.size > maxBody * 2)
      throw Error('Invalid profile file')
    const descriptor = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    let data: Buffer
    try {
      data = readFileSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), {
      authTagLength: 16,
    })
    decipher.setAuthTag(data.subarray(12, 28))
    const plain = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()])
    return JSON.parse(plain.toString('utf8')) as Profile
  }
  function save(profile: Profile) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(profile), 'utf8'),
      cipher.final(),
    ])
    const temp = join(directory, randomUUID() + '.tmp')
    try {
      writeFileSync(temp, Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]), {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      })
      renameSync(temp, path)
    } finally {
      rmSync(temp, { force: true })
    }
  }
  return { owner, load, save }
}

type Entry = {
  owner: string
  id: string
  linked: boolean
  bridge: ReturnType<typeof createBridge>
  live: Set<ServerResponse>
}
function persona(friend: Friend) {
  return {
    name: friend.name,
    preferences: [
      'You are a personal chat companion. Use this character profile in your replies.',
      'Name: ' + friend.name,
      'Gender: ' + friend.gender,
      'Persona: ' + friend.persona,
    ].join('\n'),
  }
}

export function createPersonal(
  launch: Launch,
  { transport = fetch, maxBridges = 64, agent }: PersonalOptions,
) {
  const address = new URL(launch.origin)
  if (
    launch.managed ||
    launch.host !== '127.0.0.1' ||
    !['127.0.0.1', 'localhost'].includes(address.hostname) ||
    (launch.port !== 0 &&
      launch.port !== Number(address.port || (address.protocol === 'https:' ? 443 : 80)))
  )
    throw Error('FRIDAY_PERSONAL requires a dedicated loopback origin')
  const directory = directoryFor(launch.db)
  const cache = new Map<string, Entry>()

  function evict(key: string, entry: Entry) {
    cache.delete(key)
    for (const res of entry.live) res.destroy()
    entry.bridge.close()
  }
  function authorizedAgent(owner: string) {
    // Ownership can change while the desktop process is running. Revoke only inherited streams.
    const bound = agent?.owner
    for (const [key, entry] of cache) {
      if (entry.linked && entry.owner !== bound) evict(key, entry)
    }
    return bound === owner ? agent : undefined
  }
  function invalidate(owner: string, before: Profile, after: Profile) {
    const newModel =
      !!before.detached !== !!after.detached ||
      JSON.stringify(before.model) !== JSON.stringify(after.model)
    for (const [key, entry] of cache) {
      if (entry.owner !== owner) continue
      const previous = before.friends.find((f) => f.id === entry.id)
      const current = after.friends.find((f) => f.id === entry.id)
      if (newModel || JSON.stringify(previous) !== JSON.stringify(current)) evict(key, entry)
    }
  }

  function route(
    req: IncomingMessage,
    res: ServerResponse,
    token: string,
    origin: string,
    id: string,
    path: string,
  ) {
    const store = storage(directory, token)
    const profile = store.load()
    const available = authorizedAgent(store.owner)
    const model = activeModel(profile, available)
    const friend = profile.friends.find((f) => f.id === id)
    if (id !== 'default' && !friend) return reply(res, 404, { error: 'NOT_FOUND' })
    if (!model) return reply(res, 409, { error: 'MODEL_REQUIRED' })
    const key = store.owner + ':' + id
    let entry = cache.get(key)
    if (!entry) {
      if (cache.size >= maxBridges) {
        const idle = Array.from(cache).find(([, item]) => !item.live.size)
        if (!idle) return reply(res, 429, { error: 'AGENT_LIMIT' })
        evict(...idle)
      }
      const bridge = createBridge(environment(model, token, origin), {
        transport,
        persona: friend && persona(friend),
      })
      entry = { owner: store.owner, id, linked: model === available, bridge, live: new Set() }
    }
    cache.delete(key)
    cache.set(key, entry)
    entry.live.add(res)
    res.once('close', () => entry.live.delete(res))
    req.url = path
    entry.bridge.emit('request', req, res)
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('cache-control', 'no-store')
    const expected = new URL(launch.origin)
    if (launch.port === 0) expected.port = String(req.socket.localPort)
    const origin = expected.origin
    if (
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.headersDistinct.host?.length !== 1 ||
      req.headers.host !== expected.host ||
      (req.headers.origin !== origin &&
        !(
          req.method === 'GET' &&
          req.headers.origin === undefined &&
          (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin')
        ))
    )
      return reply(res, 403, { error: 'ORIGIN' })
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
    if (req.headersDistinct.authorization?.length !== 1 || !uuid(token) || token[14] !== '4')
      return reply(res, 401, { error: 'UNAUTHORIZED' })

    const proxy = /^\/local\/([^/]+)(\/v1\/(?:info|run|approve))$/.exec(req.url!)
    if (proxy) return route(req, res, token, origin, proxy[1]!, proxy[2]!)
    const action = /^\/local\/v1\/(state|model|friends|reset|inherit)$/.exec(req.url!)?.[1]
    if (!action || req.method !== 'POST') return reply(res, 404, { error: 'NOT_FOUND' })
    if (req.headers['content-type']?.split(';')[0]!.trim().toLowerCase() !== 'application/json')
      return reply(res, 415, { error: 'EXPECTED_JSON' })
    let body
    try {
      body = await readBody(req, maxBody)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if (!body) return reply(res, 413, { error: 'TOO_LARGE' })
    // No await in this bounded read-modify-replace transaction, so concurrent updates cannot lose data.
    const store = storage(directory, token)
    const previous = store.load()
    let next: Profile
    try {
      next = change(previous, action, body, token, origin)
      const tickets = req.headersDistinct['x-friday-link']
      if (action === 'state' && tickets?.length === 1) agent?.pair?.(store.owner, tickets[0]!)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    const available = authorizedAgent(store.owner)
    if (action === 'inherit' && !available) return reply(res, 404, { error: 'NOT_FOUND' })
    const model = activeModel(next, available)
    // Validate linked metadata before exposing it, just as we validate a manually saved model.
    if (model === available) bridgeSettings(environment(model, token, origin))
    if (previous !== next) {
      store.save(next)
      invalidate(store.owner, previous, next)
    }
    reply(res, 200, {
      model: model && { baseURL: model.baseURL, model: model.model },
      friends: next.friends,
      ...(available && { agent: model === available ? 'linked' : 'available' }),
    })
  }
  return {
    handle(req: IncomingMessage, res: ServerResponse) {
      handle(req, res).catch(() => reply(res, 503, { error: 'PROFILE_UNAVAILABLE' }))
    },
    close() {
      for (const [key, entry] of cache) evict(key, entry)
    },
  }
}
