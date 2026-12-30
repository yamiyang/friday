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

import { meetings } from './meetings'
import type { Meeting } from '../apps/bridge/src/roundtable'
import type { Catalog } from '../apps/bridge/src/capabilities'

type AgentProfile = {
  id: string
  name: string
  gender: string
  persona: string
  memory?: string
  skills?: string[]
  mcp?: string[]
}
const friday: AgentProfile = { id: 'default', name: 'Friday', gender: '', persona: '' }
type Local = { workspace?: string; exec: boolean; trust: boolean }
const emptyCatalog: Catalog = { skills: [], mcp: [] }
type Model = { baseURL: string; model: string; apiKey: string }
type Profile = { model: Model | null; agents: AgentProfile[]; detached?: boolean }
type LegacyProfile = Omit<Profile, 'agents'> & { primary?: AgentProfile; friends: AgentProfile[] }
const maxAgents = 21
type LinkedAgent = Readonly<Model> & Binding
type Binding = {
  readonly owner: string
  pair?(owner: string, ticket: string): void
}
type Launch = { host: string; port: number; origin: string; db: string; managed: boolean }
export type PersonalOptions = {
  transport?: typeof fetch
  maxBridges?: number
  agent?: LinkedAgent
  binding?: Binding
  catalog?: Catalog
  local?: Local
  mcpTransport?: typeof fetch
  meetingMs?: number
}
const maxBody = 256 * 1024
const maxProfile = 1024 * 1024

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
function selection(input: unknown, resources: { id: string }[]) {
  check(Array.isArray(input) && input.length <= 12 && new Set(input).size === input.length)
  const allowed = new Set(resources.map((r) => r.id))
  return input.map((id) => {
    check(allowed.has(id))
    return id as string
  })
}

function agentId(value: unknown) {
  const id = text(value, 36).toLowerCase()
  check(id === 'default' || uuid(id))
  return id
}

function parseAgent(value: unknown, catalog: Catalog): AgentProfile {
  fields(value, ['id', 'name', 'gender', 'persona', 'memory', 'skills', 'mcp'])
  const id = agentId(value.id)
  const name = text(value.name, 40).trim()
  check(name)
  return {
    id,
    name,
    gender: text(value.gender, 20),
    persona: text(value.persona, 2000),
    ...('memory' in value && { memory: text(value.memory, 4000) }),
    ...('skills' in value && { skills: selection(value.skills, catalog.skills) }),
    ...('mcp' in value && { mcp: selection(value.mcp, catalog.mcp) }),
  }
}

function brain(profile: Profile, id: string) {
  return profile.agents.find((agent) => agent.id === id)
}

// Only a public name and a room-specific role may cross the collaboration boundary.
function publicMeeting(body: Record<string, unknown>, profile: Profile): Meeting {
  fields(body, ['id', 'topic', 'members', 'budget'])
  const { id, members, budget } = body
  check(uuid(id) && id[14] === '4')
  const topic = text(body.topic, 3000).trim()
  check(topic && Array.isArray(members) && members.length >= 2 && members.length <= 5)
  check(
    typeof budget === 'number' &&
      Number.isInteger(budget) &&
      budget >= members.length + 1 &&
      budget <= 2 * members.length + 1,
  )
  const seen = new Set<string>()
  const names = members.map((item) => {
    fields(item, ['id', 'role'])
    const member = brain(profile, text(item.id, 36))
    check(member && !seen.has(member.id))
    seen.add(member.id)
    return { id: member.id, name: member.name, role: text(item.role, 240).trim() }
  })
  return { id: id.toLowerCase(), topic, members: names, budget }
}

function workspace(db: string, owner: string, id: string) {
  let root = dirname(db)
  for (const part of ['workspaces', owner, id]) {
    root = join(root, part)
    mkdirSync(root, { recursive: true, mode: 0o700 })
    if (!lstatSync(root).isDirectory()) throw Error('Invalid workspace')
  }
  return root
}

function change(
  profile: Profile,
  action: string,
  input: Record<string, unknown>,
  token: string,
  origin: string,
  catalog: Catalog,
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
  if (action === 'agents') {
    const { op } = input
    const agents = profile.agents.slice()
    if (op === 'delete') {
      fields(input, ['op', 'id'])
      const id = agentId(input.id)
      const index = agents.findIndex((item) => item.id === id)
      check(index >= 0)
      agents.splice(index, 1)
    } else {
      fields(input, ['op', 'agent'])
      const next = parseAgent(input.agent, catalog)
      const index = agents.findIndex((item) => item.id === next.id)
      if (op === 'create') {
        check(index < 0 && next.id !== 'default' && agents.length < maxAgents)
        agents.push(next)
      } else {
        check(op === 'update' && index >= 0)
        agents[index] = next
      }
    }
    return { ...profile, agents }
  }
  fields(input, [])
  if (action === 'state') return profile
  return { ...profile, model: null, detached: action === 'reset' }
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
    if (!file) return { model: null, agents: [friday] }
    if (!file.isFile() || file.nlink !== 1 || file.size > maxProfile * 2)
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
    const profile = JSON.parse(plain.toString('utf8')) as Profile | LegacyProfile
    if ('agents' in profile) return profile
    // Keep the old IDs for sessions and workspaces. Persist only on the next explicit edit.
    const { primary = friday, friends, ...settings } = profile
    return { ...settings, agents: [primary, ...friends] }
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
  paired: boolean
  bridge: ReturnType<typeof createBridge>
  live: Set<ServerResponse>
}
function labels({ id, name }: { id: string; name: string }) {
  return { id, name }
}

export function createPersonal(
  launch: Launch,
  {
    transport = fetch,
    maxBridges = 64,
    agent,
    binding = agent,
    catalog = emptyCatalog,
    local,
    mcpTransport,
    meetingMs = 180000,
  }: PersonalOptions,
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
  const rooms = meetings(transport, Math.min(8, maxBridges), meetingMs)

  function evict(key: string, entry: Entry) {
    cache.delete(key)
    for (const res of entry.live) res.destroy()
    entry.bridge.close()
  }
  function paired(owner: string) {
    const bound = binding?.owner
    rooms.sync(bound)
    // Drop stale host grants and sessions when a ticket changes browser ownership.
    for (const [key, entry] of cache) {
      if (entry.paired !== (entry.owner === bound)) evict(key, entry)
    }
    return bound === owner
  }
  function invalidate(owner: string, before: Profile, after: Profile) {
    rooms.invalidate(owner)
    const newModel =
      !!before.detached !== !!after.detached ||
      JSON.stringify(before.model) !== JSON.stringify(after.model)
    for (const [key, entry] of cache) {
      if (entry.owner !== owner) continue
      const previous = brain(before, entry.id)
      const current = brain(after, entry.id)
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
    const authorized = paired(store.owner)
    const available = authorized ? agent : undefined
    const model = activeModel(profile, available)
    const selected = brain(profile, id)
    if (!selected) return reply(res, 404, { error: 'NOT_FOUND' })
    if (!model) return reply(res, 409, { error: 'MODEL_REQUIRED' })
    const key = store.owner + ':' + id
    let entry = cache.get(key)
    if (!entry) {
      if (cache.size >= maxBridges) {
        const idle = Array.from(cache).find(([, item]) => !item.live.size)
        if (!idle) return reply(res, 429, { error: 'AGENT_LIMIT' })
        evict(...idle)
      }
      const resources = authorized ? catalog : emptyCatalog
      const bridge = createBridge(environment(model, token, origin), {
        transport,
        mcpTransport,
        brain: {
          identity: { name: selected.name, gender: selected.gender, persona: selected.persona },
          memory: selected.memory,
          skills: resources.skills.filter((s) => selected.skills?.includes(s.id)),
          mcp: resources.mcp.filter((m) => selected.mcp?.includes(m.id)),
        },
        local:
          authorized && local
            ? { ...local, root: local.workspace ?? workspace(launch.db, store.owner, id) }
            : undefined,
      })
      entry = { owner: store.owner, id, paired: authorized, bridge, live: new Set() }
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
    const action = /^\/local\/v1\/(state|model|agents|reset|inherit|collaborate)$/.exec(
      req.url!,
    )?.[1]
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
    if (action === 'collaborate') {
      const authorized = paired(store.owner)
      const provider = activeModel(previous, authorized ? agent : undefined)
      if (!provider) return reply(res, 409, { error: 'MODEL_REQUIRED' })
      let meeting: Meeting
      try {
        meeting = publicMeeting(body, previous)
      } catch {
        return reply(res, 400, { error: 'INVALID_MEETING' })
      }
      return rooms.run(store.owner, authorized, meeting, provider, res)
    }
    let next: Profile
    try {
      next = change(
        previous,
        action,
        body,
        token,
        origin,
        binding?.owner === store.owner ? catalog : emptyCatalog,
      )
      const tickets = req.headersDistinct['x-friday-link']
      if (action === 'state' && tickets?.length === 1) binding?.pair?.(store.owner, tickets[0]!)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    const authorized = paired(store.owner)
    const available = authorized ? agent : undefined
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
      agents: next.agents,
      ...(authorized && local && { local }),
      ...(authorized &&
        (catalog.skills.length || catalog.mcp.length) && {
          catalog: { skills: catalog.skills.map(labels), mcp: catalog.mcp.map(labels) },
        }),
      ...(available && { agent: model === available ? 'linked' : 'available' }),
    })
  }
  return {
    handle(req: IncomingMessage, res: ServerResponse) {
      handle(req, res).catch(() => reply(res, 503, { error: 'PROFILE_UNAVAILABLE' }))
    },
    close() {
      rooms.close()
      for (const [key, entry] of cache) evict(key, entry)
    },
  }
}
