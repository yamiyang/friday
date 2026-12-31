import { randomUUID } from 'node:crypto'
import { openLibrary, validateProvider, type Connection } from 'friday-being/client'
import { executionTrace } from './agent-host/execution-trace'
import { liveProjection } from './cards/live'
import { cards } from './cards/catalog'
import { redactor } from '../apps/bridge/src/recording'
import { recovery } from './agent-host/resume-turn'
import { join } from 'node:path'
import { homedir } from 'node:os'

import { isDeepStrictEqual } from 'node:util'
import { atomic } from './atomic'
import { createBoards } from './cards/boards'
import { openAgentStore, type AgentProfile, type Model, type Profile } from './agent-store'
import { changeBook, connectOptions, contactBook, publicBook } from './contacts'
import { transcripts } from './conversation/transcripts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { basename, dirname } from 'node:path'
import { createBridge, readBody, reply, uuid } from '../apps/bridge/src/index'
import type { StreamEvent } from '../apps/bridge/src/recording'
import { resilientTransport } from './agent-host/model-transport'
import { resumeTurn } from './agent-host/resume-turn'

type LinkedAgent = Readonly<Model> &
  Binding & {
    stream?: boolean
    tokenParameter?: 'max_tokens' | 'max_completion_tokens'
    timeoutMs?: number
  }
type Binding = {
  readonly owner: string
  pair?(owner: string, ticket: string): void
}
type Launch = { host: string; port: number; origin: string; db: string; relay?: string }
export type PersonalOptions = {
  transport?: typeof fetch
  maxBridges?: number
  agent?: LinkedAgent
  binding?: Binding
  beingHome?: string
  env?: NodeJS.ProcessEnv
}
const maxBody = 256 * 1024

function validate(model: Model, token: string) {
  check(model.apiKey !== token && model.model !== token && model.model !== model.apiKey)
  validateProvider(model)
}
function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid profile')
}
function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value))
  check(Object.keys(value).every((key) => keys.includes(key)))
}
function text(value: unknown, limit: number): string {
  check(typeof value === 'string' && !value.includes('\0') && value.length <= limit)
  return value
}
function agentId(value: unknown) {
  const id = text(value, 36).toLowerCase()
  check(id === 'default' || uuid(id))
  return id
}

function parseAgent(value: unknown): AgentProfile {
  fields(value, ['id', 'name', 'gender', 'persona'])
  const name = text(value.name, 40).trim()
  check(name)
  return {
    id: agentId(value.id),
    name,
    gender: text(value.gender, 20),
    persona: text(value.persona, 2000),
  }
}
function lookup(profile: Profile, id: string) {
  return profile.agents.find((agent) => agent.id === id)
}

function change(
  profile: Profile,
  action: string,
  input: Record<string, unknown>,
  token: string,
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
    validate(next, token)
    return { ...profile, model: next }
  }
  if (action === 'agents') {
    fields(input, ['op', 'agent'])
    const next = parseAgent(input.agent)
    check(
      input.op === 'create' &&
        next.id !== 'default' &&
        !profile.agents.some((v) => v.id === next.id || v.name === next.name),
    )
    return { ...profile, agents: [...profile.agents, next] }
  }
  fields(input, [])
  if (action === 'state') return profile
  return { ...profile, model: null, detached: action === 'reset' }
}

// Resolve a read-only fallback separately from the profile used for edits and storage.
function activeModel(profile: Profile, agent: LinkedAgent | undefined): Model | null {
  return profile.model ?? (profile.detached ? null : (agent ?? null))
}

type BrowserStore = ReturnType<ReturnType<typeof openAgentStore>['browser']>

function historyRequest(input: Record<string, unknown>) {
  const { op, before, session } = input
  const agent = agentId(input.agent)
  check(op === 'list' || op === 'delete' || op === 'read')
  if (op === 'delete') fields(input, ['agent', 'op', 'session'])
  else {
    fields(input, op === 'list' ? ['agent', 'op', 'before'] : ['agent', 'op', 'before', 'session'])
    check(before === undefined || (Number.isSafeInteger(before) && Number(before) > 0))
  }
  if (op === 'list') return { op, agent, before: before as number | undefined } as const
  check(uuid(session))
  return { op, agent, session, before: before as number | undefined } as const
}

type Entry = {
  owner: string
  id: string
  bridge: ReturnType<typeof createBridge>
  live: Set<ServerResponse>
  person: ReturnType<ReturnType<typeof openLibrary>['open']>
  linking?: Promise<void>
  connection?: Connection
}
export function createPersonal(
  launch: Launch,
  {
    transport = fetch,
    maxBridges = 64,
    agent,
    binding = agent,
    beingHome = homedir(),
    env = process.env,
  }: PersonalOptions,
) {
  const address = new URL(launch.origin)
  if (
    launch.host !== '127.0.0.1' ||
    !['127.0.0.1', 'localhost'].includes(address.hostname) ||
    (launch.port !== 0 &&
      launch.port !== Number(address.port || (address.protocol === 'https:' ? 443 : 80)))
  )
    throw Error('FRIDAY_PERSONAL requires a dedicated loopback origin')
  if (/^agent\.db(?:-wal|-shm|-journal)?$/i.test(basename(launch.db)))
    throw Error('FRIDAY_PERSONAL requires separate relay and Agent databases')
  const database = openAgentStore(dirname(launch.db))
  let native: ReturnType<typeof openLibrary> | undefined
  const library = () => (native ??= openLibrary(beingHome, env))
  const boards = createBoards(
    database.db,
    (store, id, session, create) => {
      const known = lookup((store as BrowserStore).load(), id)!
      const native = library()
        .list()
        .find((being) => being.name === known.name)
      const identity = { ...known, ...native }
      // Opening a Being creates it, so a page that only looks must not.
      if (!native && !create) return { identity }
      return { identity, insight: library().open(identity).inspect(session) }
    },
    cards,
  )
  const traces = executionTrace(join(beingHome, '.friday', 'being', 'execution.sqlite'))
  const cache = new Map<string, Entry>()
  const retiring = new Set<Promise<void>>()
  const providerTransport = resilientTransport(transport)

  function archive(store: BrowserStore, id: string) {
    return transcripts(database.db, store.owner, id, store.codec)
  }
  function history(
    res: ServerResponse,
    store: BrowserStore,
    profile: Profile,
    body: Record<string, unknown>,
    token: string,
  ) {
    let request
    try {
      request = historyRequest(body)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    const { agent, op, before, session } = request
    const selected = lookup(profile, agent)
    if (!selected) return reply(res, 404, { error: 'NOT_FOUND' })
    const log = archive(store, agent)
    const key = store.owner + ':' + agent
    const entry = cache.get(key)
    if (op === 'list') return reply(res, 200, log.list(before))
    if (op === 'read') {
      const page = log.read(session, before)
      if (!page) return reply(res, 404, { error: 'NOT_FOUND' })
      const active = before === undefined ? entry?.bridge.active(session) : undefined
      if (active) {
        const pending = page.messages.find((item) => item.id === active.messageId)!
        pending.status = 'running'
        delete pending.error
      }
      return reply(res, 200, active ? { ...page, active } : page)
    }
    if (entry?.bridge.busySession(session)) return reply(res, 409, { error: 'SESSION_BUSY' })
    // Being keeps its own record of the conversation, with or without a live connection.
    // If it cannot erase that record, the transcript stays so the owner can try again.
    const removed = atomic(database.db, () => {
      if (!log.remove(session)) return false
      const person = entry?.person ?? library().open(selected)
      person.endSession(session)
      traces.remove(store.owner, agent, session)
      boards.remove(store, agent, session)
      return true
    })
    if (!removed) return reply(res, 404, { error: 'NOT_FOUND' })
    if (entry?.person.viewing(session)) {
      evict(key, entry)
      // Its contacts must not lose the Being because of a conversation on this computer.
      void connect(store, token)
    }
    return reply(res, 200, { ok: true })
  }
  // Agent owns the transfers. Chat only names a Being and one of its Bodies, then forwards
  // the owner's choice. Every answer lists all Bodies. Only the paired owner reaches this.
  function workspace(res: ServerResponse, profile: Profile, body: Record<string, unknown>) {
    let id
    try {
      fields(body, ['agent', 'body', 'relationship', 'hours'])
      id = agentId(body.agent)
      check(Object.keys(body).length === 1 || typeof body.body === 'string')
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    const selected = lookup(profile, id)
    if (!selected) return reply(res, 404, { error: 'NOT_FOUND' })
    const { bodies } = library()
    try {
      if (typeof body.body === 'string')
        bodies.transfer(selected.name, body.relationship, body.hours, body.body)
    } catch (error) {
      const reason = error instanceof Error && error.message
      if (reason === 'INVALID_LOCAL_POLICY') return reply(res, 400, { error: 'BAD_REQUEST' })
      if (reason === 'BODY_NOT_FOUND') return reply(res, 404, { error: 'NOT_FOUND' })
      throw error
    }
    return reply(res, 200, { bodies: bodies.list(selected.name) })
  }

  const relay = launch.relay ?? launch.origin.replace(/^http/, 'ws') + '/relay'
  const books = (store: BrowserStore, id: string) =>
    contactBook(database.db, store.owner, id, store.codec)
  async function link(store: BrowserStore, key: string, entry: Entry) {
    // The previous instance must let go of its tasks and its mailbox first.
    await Promise.all(retiring)
    if (cache.get(key) !== entry) return
    const book = books(store, entry.id)
    entry.connection = await entry.person.connect(connectOptions(book, book.load()!, relay))
  }
  /**
   * Bring every enabled Being online. A connection belongs to its open Being, so it ends with
   * eviction, a new model, a new pairing or the end of this process.
   */
  function connect(store: BrowserStore, token: string) {
    const profile = store.load()
    const model = activeModel(profile, agent)
    return Promise.allSettled(
      profile.agents.map(async (selected) => {
        const book = books(store, selected.id).load()
        if (!model || !book || book.off) return
        const entry = obtain(store, selected, model, token)
        if (entry) await (entry.linking ??= link(store, store.owner + ':' + selected.id, entry))
      }),
    )
  }
  async function contacts(
    res: ServerResponse,
    store: BrowserStore,
    profile: Profile,
    { agent: name, ...input }: Record<string, unknown>,
    token: string,
  ) {
    let id
    try {
      id = agentId(name)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if (!lookup(profile, id)) return reply(res, 404, { error: 'NOT_FOUND' })
    const key = store.owner + ':' + id
    const book = books(store, id)
    let next
    try {
      const { op, contact, task, succeeded, text: result } = input
      if (op === 'read') fields(input, ['op'])
      else if (op === 'settle') {
        fields(input, ['op', 'contact', 'task', 'succeeded', 'text'])
        check(typeof succeeded === 'boolean')
        await cache
          .get(key)!
          .connection!.settle(text(contact, 2048), text(task, 64), succeeded, text(result, 4096))
      } else next = changeBook(book.load(), input)
    } catch (error) {
      return (error as Error).message === 'NOT_ENABLED'
        ? reply(res, 409, { error: 'NOT_ENABLED' })
        : reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if (next) {
      book.save(next)
      const entry = cache.get(key)
      if (next.off && entry) evict(key, entry)
      await connect(store, token)
    }
    const saved = book.load()
    if (!saved) return reply(res, 200, { enabled: false })
    const connection = cache.get(key)?.connection
    reply(res, 200, {
      enabled: true,
      online: !!connection,
      ...publicBook(saved),
      uncertain: (connection?.uncertain() ?? []).map(({ principal, task }) => ({
        contact: principal,
        task: task.id,
        // Only plain text is accepted from contacts.
        text: task
          .history!.flatMap(({ parts }) => parts.map((part) => (part as { text: string }).text))
          .join('\n'),
      })),
    })
  }

  function board(
    res: ServerResponse,
    store: BrowserStore,
    profile: Profile,
    body: Record<string, unknown>,
  ) {
    const { agent, session, board: input } = body
    try {
      fields(body, ['agent', 'session', 'board'])
      check(session === undefined || uuid(session))
      const id = agentId(agent)
      if (!lookup(profile, id)) return reply(res, 404, { error: 'NOT_FOUND' })
      check(
        'board' in body ? boards.save(store, id, session as string | undefined, input) : session,
      )
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if ('board' in body) return reply(res, 200, { ok: true })
    // Without a board, read the Being again and answer with both boards of the conversation.
    return reply(res, 200, { boards: boards.refresh(store, agentId(agent), session as string) })
  }

  function evict(key: string, entry: Entry) {
    cache.delete(key)
    for (const res of entry.live) res.destroy()
    entry.bridge.abortAll()
    const settled = entry.bridge.drained().then(() => entry.person.drain())
    retiring.add(settled)
    void settled.finally(() => retiring.delete(settled))
  }
  function paired(owner: string) {
    const bound = binding?.owner
    // Close stale connections when a ticket changes browser ownership.
    for (const [key, entry] of cache) {
      if (entry.owner !== bound) evict(key, entry)
    }
    boards.close(bound)
    return bound === owner
  }
  function invalidate(before: Profile, after: Profile) {
    const newModel =
      !!before.detached !== !!after.detached || !isDeepStrictEqual(before.model, after.model)
    for (const [key, entry] of cache) {
      const previous = lookup(before, entry.id)
      const current = lookup(after, entry.id)
      if (newModel || !isDeepStrictEqual(previous, current)) evict(key, entry)
    }
  }

  /** Open a Being, or return nothing when all places are taken. */
  function obtain(store: BrowserStore, selected: AgentProfile, model: Model, token: string) {
    const { id } = selected
    const key = store.owner + ':' + id
    let entry = cache.get(key)
    if (!entry) {
      if (cache.size >= maxBridges) {
        const idle = Array.from(cache).find(
          ([, item]) => !item.live.size && !item.linking && !item.bridge.busy(),
        )
        if (!idle) return
        evict(...idle)
      }
      const person = library().open(selected, {
        baseURL: model.baseURL,
        apiKey: model.apiKey,
        model: model.model,
        transport: providerTransport,
        ...(model === agent
          ? {
              stream: agent.stream,
              tokenParameter: agent.tokenParameter,
              timeoutMs: agent.timeoutMs,
            }
          : {}),
      })
      const bridge = createBridge({
        send: (session, message, emit, signal, ids) =>
          boards.turn(store, id, session, async (note) => {
            const redact = redactor(model.apiKey, token)
            const trace = traces.start(
              { owner: store.owner, codec: store.codec, agent: id, session, turnId: ids.turnId },
              redact,
            )
            const live = liveProjection(ids, redact, (value) =>
              boards.project(store, id, session, value),
            )
            let acted = false
            const publish = (event: StreamEvent) => {
              if (event.type === 'tool') acted = true
              emit(event)
              trace.event(event)
              try {
                note(event)
                live.event(event)
              } catch {
                /* Optional presentation. */
              }
            }
            try {
              const reply = await resumeTurn(
                async (text, active) => {
                  trace.run()
                  const result = await person.send(session, text, publish, active)
                  trace.finish(result)
                  return result
                },
                message,
                publish,
                signal,
              )
              return recovery(reply, acted)
            } finally {
              live.close()
            }
          }),
        history: archive(store, id),
        token,
        apiKey: model.apiKey,
      })
      entry = { owner: store.owner, id, person, bridge, live: new Set() }
    }
    cache.delete(key)
    cache.set(key, entry)
    return entry
  }

  function route(
    res: ServerResponse,
    token: string,
    id: string,
    input?: Record<string, unknown>,
    action: 'info' | 'run' | 'attach' | 'stop' = 'info',
  ) {
    const store = database.browser(token)
    if (!paired(store.owner)) return reply(res, 403, { error: 'UNPAIRED' })
    const profile = store.load()
    const selected = lookup(profile, id)
    if (!selected) return reply(res, 404, { error: 'NOT_FOUND' })
    if (action === 'attach' || action === 'stop') {
      const body = input!
      if (Object.keys(body).length !== 1 || !uuid(body.session))
        return reply(res, 400, { error: 'BAD_REQUEST' })
      const entry = cache.get(store.owner + ':' + id)
      if (action === 'stop') {
        entry?.bridge.stop(body.session)
        return reply(res, 200, { ok: true })
      }
      if (!entry?.bridge.attach(body.session, res)) return reply(res, 404, { error: 'NOT_RUNNING' })
      entry.live.add(res)
      res.once('close', () => entry.live.delete(res))
      return
    }
    const model = activeModel(profile, agent)
    if (!model) return reply(res, 409, { error: 'MODEL_REQUIRED' })

    let turn: { session: string; message: string } | undefined
    if (action === 'run') {
      const body = input!
      const { session, message } = body
      if (
        Object.keys(body).length !== 2 ||
        !uuid(session) ||
        typeof message !== 'string' ||
        !message.trim() ||
        message.length > 4096
      )
        return reply(res, 400, { error: 'BAD_REQUEST' })
      turn = { session, message }
    }

    const entry = obtain(store, selected, model, token)
    if (!entry) return reply(res, 429, { error: 'AGENT_LIMIT' })
    if (!turn)
      return reply(res, 200, { name: selected.name, model: model.model, tools: entry.person.tools })
    if (entry.bridge.busy() || entry.person.busy()) return reply(res, 409, { error: 'BUSY' })
    entry.live.add(res)
    res.once('close', () => entry.live.delete(res))
    return entry.bridge.run(turn.session, turn.message, res)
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

    const proxy = /^\/local\/([^/]+)\/v1\/(info|run|attach|stop|approve)$/.exec(req.url!)
    if (req.url === '/local/v1/boards' && req.method === 'GET') {
      const store = database.browser(token)
      if (!paired(store.owner)) return reply(res, 403, { error: 'UNPAIRED' })
      return boards.stream(
        store,
        store.load().agents.map(({ id }) => id),
        res,
      )
    }
    if (proxy?.[2] === 'info' && req.method === 'GET') return route(res, token, proxy[1]!)
    const run = proxy?.[2] === 'run'
    const attach = proxy?.[2] === 'attach'
    const stop = proxy?.[2] === 'stop'
    const approval = proxy?.[2] === 'approve'
    const action =
      /^\/local\/v1\/(state|model|agents|reset|inherit|history|trace|body|boards|contacts)$/.exec(
        req.url!,
      )?.[1]
    if ((!action && !run && !approval && !attach && !stop) || req.method !== 'POST')
      return reply(res, 404, { error: 'NOT_FOUND' })
    if (req.headers['content-type']?.split(';')[0]!.trim().toLowerCase() !== 'application/json')
      return reply(res, 415, { error: 'EXPECTED_JSON' })
    let body
    try {
      body = await readBody(req, maxBody)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if (!body) return reply(res, 413, { error: 'TOO_LARGE' })
    if (run) return route(res, token, proxy![1]!, body, 'run')
    if (attach) return route(res, token, proxy![1]!, body, 'attach')
    if (stop) return route(res, token, proxy![1]!, body, 'stop')
    // No await in this bounded read-modify-replace transaction, so concurrent updates cannot lose data.
    const store = database.browser(token)
    const tickets = req.headersDistinct['x-friday-link']
    if (action === 'state' && tickets?.length === 1) {
      try {
        fields(body, [])
        binding?.pair?.(store.owner, tickets[0]!)
      } catch {
        return reply(res, 400, { error: 'BAD_REQUEST' })
      }
    }
    if (!paired(store.owner)) return reply(res, 403, { error: 'UNPAIRED' })
    if (approval) {
      const { session, id, allow } = body
      if (
        Object.keys(body).length !== 3 ||
        !uuid(session) ||
        !uuid(id) ||
        typeof allow !== 'boolean'
      )
        return reply(res, 400, { error: 'BAD_REQUEST' })
      // Decisions can only reach the connected instance. Never open a new one on a vote.
      const connection = cache.get(store.owner + ':' + proxy![1])
      if (!connection?.person.approve(session, id, allow))
        return reply(res, 409, { error: 'APPROVAL_EXPIRED' })
      connection.bridge.decided(session)
      return reply(res, 200, { ok: true })
    }
    const previous = store.load()
    if (action === 'trace') {
      const { agent, session, turnId, after } = body
      if (
        Object.keys(body).length !== 4 ||
        typeof agent !== 'string' ||
        !uuid(session) ||
        !uuid(turnId) ||
        !Number.isSafeInteger(after) ||
        Number(after) < 0
      )
        return reply(res, 400, { error: 'BAD_REQUEST' })
      if (!lookup(previous, agent)) return reply(res, 404, { error: 'NOT_FOUND' })
      const page = traces.read(
        { owner: store.owner, codec: store.codec, agent, session, turnId },
        Number(after),
      )
      return page ? reply(res, 200, page) : reply(res, 404, { error: 'NOT_FOUND' })
    }
    if (action === 'history') return history(res, store, previous, body, token)
    if (action === 'body') return workspace(res, previous, body)
    if (action === 'contacts') return contacts(res, store, previous, body, token)
    if (action === 'boards') return board(res, store, previous, body)
    const available = agent
    const roster = previous.agents.map((ref) => ({ ...ref }))
    for (const identity of library().list()) {
      const existing = roster.find((ref) => ref.name === identity.name)
      if (existing) Object.assign(existing, identity)
      else roster.push({ id: randomUUID(), ...identity })
    }
    const extra = roster.slice(previous.agents.length)
    const current = extra.length
      ? { ...previous, agents: [...previous.agents, ...extra] }
      : previous
    let next: Profile
    try {
      next = change(current, action!, body, token)
    } catch {
      return reply(res, 400, { error: 'BAD_REQUEST' })
    }
    if (action === 'agents') library().open(next.agents.at(-1)!)
    if (action === 'inherit' && !available) return reply(res, 404, { error: 'NOT_FOUND' })
    const model = activeModel(next, available)
    // Validate linked metadata before exposing it, just as we validate a manually saved model.
    if (model === available) validate(model, token)
    if (previous !== next) {
      // Preserve legacy rows for old transcripts. New rows only link a browser ID to
      // a native name. The authoritative gender and persona stay in Being.
      store.save({
        ...next,
        agents: [
          ...previous.agents,
          ...next.agents
            .slice(previous.agents.length)
            .map(({ id, name }) => ({ id, name, gender: '', persona: '' })),
        ],
      })
      invalidate(previous, next)
      for (const { id } of next.agents.slice(previous.agents.length)) boards.announce(store, id)
    }
    const heads: Record<string, unknown> = {}
    for (const { id } of next.agents) {
      const latest = archive(store, id).latest()
      if (latest) heads[id] = latest
    }
    reply(res, 200, {
      ...(Object.keys(heads).length > 0 && { history: heads }),
      model: model && { baseURL: model.baseURL, model: model.model },
      agents: action === 'agents' ? [...roster, next.agents.at(-1)!] : roster,
      ...(available && { agent: model === available ? 'linked' : 'available' }),
    })
    void connect(store, token)
  }
  return {
    handle(req: IncomingMessage, res: ServerResponse) {
      handle(req, res).catch(() => reply(res, 503, { error: 'PROFILE_UNAVAILABLE' }))
    },
    async close() {
      for (const [key, entry] of cache) evict(key, entry)
      boards.close()
      await Promise.all(retiring)
      database.close()
      traces.close()
      native?.close()
    },
  }
}
