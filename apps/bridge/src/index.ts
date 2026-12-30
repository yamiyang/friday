import { randomUUID, timingSafeEqual } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createFridaySession, type FridayOptions } from '@friday/agent'

import { needsReview } from '@friday/body'
import type { Catalog } from './capabilities'
import { execution } from './execution'
import { beginRecording, type History, type StreamEvent } from './recording'

export type { History } from './recording'

type Env = Record<string, string | undefined>
interface BridgeOptions {
  history?: History
  brain?: {
    identity: { name: string; gender: string; persona: string }
    memory?: string
    recall?: () => string
    skills: Catalog['skills']
    mcp: Catalog['mcp']
  }
  local?: { root: string; exec: boolean; trust: boolean }
  mcpTransport?: typeof fetch
  transport?: typeof fetch
  turnMs?: number
  modelIdleMs?: number
  idleMs?: number
  maxSessions?: number
  maxStreamBytes?: number
  maxProviderBytes?: number
  persona?: { name: string; preferences: string }
}

export function bridgeSettings(env: Env) {
  const token = env.FRIDAY_CHAT_TOKEN ?? ''
  if (!/^[!-~]{32,}$/.test(token) || token === env.FRIDAY_API_KEY)
    throw Error('Invalid FRIDAY_CHAT_TOKEN')
  const origin = env.FRIDAY_CHAT_ORIGIN ?? 'http://localhost:8080'
  if (!/^https?:\/\//.test(origin) || URL.parse(origin)?.origin !== origin)
    throw Error('Invalid FRIDAY_CHAT_ORIGIN')
  const root = env.FRIDAY_WORKSPACE ? realpathSync(env.FRIDAY_WORKSPACE) : undefined
  const directory = root && statSync(root)
  // Each new session constructs its own LocalBody. Pin the original directory across sessions.
  function available() {
    if (!root || !directory) return true
    const now = statSync(root, { throwIfNoEntry: false })
    return now?.dev === directory.dev && now.ino === directory.ino
  }
  const tools = root ? ['fs.read', 'fs.write'] : []
  const provider: FridayOptions = {
    baseURL: env.FRIDAY_BASE_URL ?? '',
    apiKey: env.FRIDAY_API_KEY ?? '',
    model: env.FRIDAY_MODEL ?? '',
    stream: true,
    prompt: {},
    root,
    grants: tools,
  }
  // Have the SDK validate endpoint, credentials and the optional workspace before listening.
  createFridaySession(provider)
  if ([token, provider.apiKey].includes(provider.model)) throw Error('Invalid FRIDAY_MODEL')
  return { provider, tools, origin, available, expected: Buffer.from('Bearer ' + token) }
}

const line = (event: object) => JSON.stringify(event) + '\n'
type Review = { id: string; resolve: (allow: boolean) => void }

// Never send provider response bodies, endpoint details or raw SDK errors to the UI.
const providerErrors = new Map([
  ['transport_error', 'PROVIDER_NETWORK'],
  ['invalid_response', 'PROVIDER_RESPONSE'],
  ['http_401', 'PROVIDER_AUTH'],
  ['http_403', 'PROVIDER_AUTH'],
  ['http_429', 'PROVIDER_RATE_LIMIT'],
  ['http_408', 'TIMEOUT'],
  ['http_504', 'TIMEOUT'],
  ['timeout', 'TIMEOUT'],
])

// A conversation owns one live response and its approvals. In durable mode it is
// discarded after each request, so the next model sees only committed context.
function conversation(
  provider: FridayOptions,
  limits: Required<
    Pick<
      BridgeOptions,
      | 'transport'
      | 'turnMs'
      | 'modelIdleMs'
      | 'idleMs'
      | 'maxSessions'
      | 'maxStreamBytes'
      | 'maxProviderBytes'
    >
  > &
    BridgeOptions,
) {
  let stream: ServerResponse | undefined
  let recording: ReturnType<typeof beginRecording> | undefined
  let friday: ReturnType<typeof createFridaySession> | undefined
  let controller: AbortController
  let bytes: number
  let upstreamBytes: number
  let pending: Review | undefined
  let failure: string
  let actionId: string
  let silence: NodeJS.Timeout
  function decide(id: string, allow: boolean) {
    if (pending?.id !== id) return false
    pending.resolve(allow)
    pending = undefined
    return true
  }
  function cancel(code: string) {
    pending?.resolve(false)
    pending = undefined
    controller.abort(code)
  }
  function emit(event: StreamEvent) {
    controller.signal.throwIfAborted()
    const data = line(event)
    bytes += Buffer.byteLength(data)
    if (bytes > limits.maxStreamBytes) {
      cancel('OUTPUT_LIMIT')
      controller.signal.throwIfAborted()
    }
    try {
      recording?.event(event)
    } catch {
      cancel('HISTORY_UNAVAILABLE')
      controller.signal.throwIfAborted()
    }
    stream!.write(data)
  }
  const { brain, local } = limits
  const adapter = brain
    ? execution(
        local?.root,
        local?.exec ?? false,
        brain.mcp,
        () => controller.signal,
        limits.mcpTransport,
      )
    : {}
  const config: FridayOptions = {
    ...provider,
    ...adapter,
    timeoutMs: limits.turnMs,
    allowTextStop: true,
    async transport(url, init) {
      const signal = AbortSignal.any([controller.signal, init!.signal!])
      signal.throwIfAborted()
      // An injected transport can ignore AbortSignal. Release the session even then.
      let failed: () => void
      const promise = new Promise<never>((_, reject) => {
        failed = () => reject(signal.reason)
      })
      signal.addEventListener('abort', failed!, { once: true })
      let response
      try {
        response = await Promise.race([limits.transport(url, { ...init, signal }), promise])
      } finally {
        signal.removeEventListener('abort', failed!)
      }
      if (!response.ok || !response.body) return response
      // Bound even an unterminated SSE frame or a non-streaming JSON reply.
      const limiter = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, sink) {
          upstreamBytes += chunk.byteLength
          if (upstreamBytes > limits.maxProviderBytes) {
            cancel('OUTPUT_LIMIT')
            sink.error(Error('Response too large'))
          } else sink.enqueue(chunk)
        },
      })
      return new Response(response.body.pipeThrough(limiter, { signal }), response)
    },
    onModelStart() {
      emit({ type: 'thinking' })
      silence = setTimeout(
        () => cancel(actionId ? 'STREAM_IDLE_TOOL' : 'STREAM_IDLE'),
        limits.modelIdleMs,
      )
    },
    onEvent(event) {
      // Pauses for tools and human decisions only count towards the overall limit.
      if (event.type === 'completed' || event.type === 'error') clearTimeout(silence)
      if (('text' in event && event.text.trim()) || (event.type === 'tool.delta' && event.fragment))
        silence.refresh()
      if (event.type === 'reasoning.delta') emit({ type: 'reasoning', text: event.text })
      // Empty deltas can accompany roles, reasoning and finish markers. Preserve real whitespace.
      if (event.type === 'text.delta' && event.text !== '') emit({ type: 'text', text: event.text })
      if (event.type === 'error')
        failure =
          providerErrors.get(event.code) ??
          (event.code.startsWith('http_5') ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_REQUEST')
      if (event.type === 'completed' && event.reply.kind === 'tool') {
        const { name, args } = event.reply.action
        if (Object.values(args).some((value) => typeof value !== 'string'))
          throw Error('Invalid tool arguments')
        // Provider IDs may repeat. Approval IDs belong to this gateway.
        actionId = randomUUID()
        emit({ type: 'tool', id: actionId, name, args })
      }
    },
    onToolResult: ({ name }, result) => emit({ type: 'result', id: actionId, name, result }),
  }
  async function run(
    message: string,
    res: ServerResponse,
    turn?: ReturnType<typeof beginRecording>,
  ) {
    actionId = ''
    recording = turn
    stream = res
    controller = new AbortController()
    bytes = 0
    upstreamBytes = 0
    const disconnected = () => cancel('DISCONNECTED')
    const timer = setTimeout(() => cancel('TIMEOUT'), limits.turnMs)
    res.once('close', disconnected)
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'x-accel-buffering': 'no',
    })
    failure = 'RUN_FAILED'
    let final: Record<string, unknown> | undefined
    let answer: string | undefined
    try {
      const learned = brain?.recall?.()
      const prompt = learned
        ? { ...config.prompt, memory: [config.prompt!.memory, learned].filter(Boolean).join('\n') }
        : config.prompt
      friday ??= createFridaySession({ ...config, prompt, previous: recording?.previous })
      const state = await friday.send(message, async ({ name, args }) => {
        if (local && !name.startsWith('mcp.') && (local.trust || !needsReview({ name, args })))
          return true
        return new Promise<boolean>((resolve) => {
          pending = { id: actionId, resolve }
          emit({ type: 'approval', id: actionId, name, args })
        })
      })
      if (state.status === 'completed') {
        answer = recording ? recording.visible(state.output) : state.output
        if (recording && !answer.trim()) failure = 'PROVIDER_RESPONSE'
        else final = { type: 'done', used: state.used, steps: state.step }
      } else if (state.output === 'denied') failure = 'DENIED'
    } catch {
      // Keep the generic error. SDK exceptions may contain sensitive configuration.
    } finally {
      clearTimeout(timer)
      clearTimeout(silence)
      res.off('close', disconnected)
      pending = undefined
      stream = undefined
    }
    try {
      recording?.flush()
    } catch {
      cancel('HISTORY_UNAVAILABLE')
    }
    let terminal = controller.signal.aborted
      ? { type: 'error', code: controller.signal.reason }
      : (final ?? { type: 'error', code: failure })
    try {
      recording?.finish(terminal, terminal.type === 'done' ? answer : undefined)
    } catch {
      terminal = { type: 'error', code: 'HISTORY_UNAVAILABLE' }
    }
    if (!res.destroyed) res.end(line(terminal))
  }
  return {
    run,
    decide,
    get busy() {
      return !!stream
    },
  }
}

export function reply(res: ServerResponse, status: number, body: object) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

export async function readBody(req: IncomingMessage, limit = 65536) {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > limit) {
      req.resume()
      return
    }
    chunks.push(chunk)
  }
  const value: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
  )
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error()
  return value as Record<string, unknown>
}

export function uuid(input: unknown): input is string {
  return (
    typeof input === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input)
  )
}

export function createBridge(env: Env, options: BridgeOptions = {}) {
  const { provider, tools, origin, available, expected } = bridgeSettings(
    options.brain ? { ...env, FRIDAY_WORKSPACE: undefined } : env,
  )
  const token = env.FRIDAY_CHAT_TOKEN!
  const { persona, ...overrides } = options
  const { brain, local } = options
  if (brain) {
    provider.prompt = {
      identity: brain.identity,
      memory: brain.memory,
      skills: brain.skills,
      projectRules: [
        local &&
          'LocalBody uses real files under your workspace. Use relative paths. Writes persist. Friday handles confirmation.',
        local?.exec &&
          'Terminal commands run on the host without a sandbox. Use one command at a time.',
        ...brain.mcp.map(
          (m) => 'MCP tool mcp_' + m.id + ': ' + m.name + '. Request approval for each call.',
        ),
      ]
        .filter(Boolean)
        .join('\n'),
    }
    if (local) {
      tools.push('fs.read', 'fs.write')
      if (local.exec) tools.push('sandbox.exec')
    }
    tools.push(...brain.mcp.map((m) => 'mcp.' + m.id))
  } else if (persona) provider.prompt = { preferences: persona.preferences }
  const limits = {
    transport: fetch,
    turnMs: 180000,
    modelIdleMs: 45000,
    idleMs: 1800000,
    maxSessions: 16,
    maxStreamBytes: 1048576,
    maxProviderBytes: 4194304,
    ...overrides,
  }
  const sessions = new Map<string, ReturnType<typeof conversation>>()
  const timers = new Map<string, NodeJS.Timeout>()

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const fail = (status: number, error: string) => reply(res, status, { error })
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('vary', 'Origin')
    if (req.headers.origin !== undefined) {
      if (req.headers.origin !== origin) return fail(403, 'ORIGIN')
      res.setHeader('access-control-allow-origin', origin)
      if (req.method === 'OPTIONS') {
        res.setHeader('access-control-allow-methods', 'GET, POST')
        res.setHeader('access-control-allow-headers', 'Authorization, Content-Type')
        res.writeHead(204).end()
        return
      }
    }
    const actual = Buffer.from(req.headers.authorization ?? '')
    if (
      req.headersDistinct.authorization?.length !== 1 ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    )
      return fail(401, 'UNAUTHORIZED')
    if (req.method === 'GET' && req.url === '/v1/info')
      return reply(res, 200, {
        name: brain?.identity.name ?? persona?.name ?? 'Friday',
        model: provider.model,
        tools,
      })
    if (req.method !== 'POST' || (req.url !== '/v1/run' && req.url !== '/v1/approve'))
      return fail(404, 'NOT_FOUND')
    if (req.headers['content-type']?.split(';')[0]!.trim().toLowerCase() !== 'application/json')
      return fail(415, 'EXPECTED_JSON')
    const body = await readBody(req)
    if (!body) return fail(413, 'TOO_LARGE')
    const { session, message, id, allow } = body
    if (!uuid(session)) return fail(400, 'INVALID_SESSION')
    const current = sessions.get(session)
    if (req.url === '/v1/approve') {
      if (!uuid(id) || typeof allow !== 'boolean') return fail(400, 'INVALID_APPROVAL')
      if (!current?.decide(id, allow)) return fail(409, 'NO_APPROVAL')
      return reply(res, 200, { ok: true })
    }
    if (typeof message !== 'string' || !message.trim() || message.length > 12000)
      return fail(400, 'INVALID_MESSAGE')
    if (current?.busy) return fail(409, 'BUSY')
    if (!current && sessions.size >= limits.maxSessions) return fail(429, 'SESSION_LIMIT')
    if (!available()) return fail(503, 'WORKSPACE_UNAVAILABLE')
    const entry = current ?? conversation(provider, limits)
    let recording
    if (limits.history) {
      try {
        recording = beginRecording(limits.history, session, message, provider.apiKey, token)
      } catch {
        return fail(503, 'HISTORY_UNAVAILABLE')
      }
    }
    clearTimeout(timers.get(session))
    sessions.set(session, entry)
    await entry.run(message, res, recording)
    if (recording) {
      sessions.delete(session)
      return
    }
    timers.set(
      session,
      setTimeout(() => {
        sessions.delete(session)
        timers.delete(session)
      }, limits.idleMs).unref(),
    )
  }

  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    handle(req, res).catch(() => reply(res, 400, { error: 'BAD_REQUEST' }))
  })
  server.on('close', () => {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    sessions.clear()
  })
  return Object.assign(server, { busySession: (session: string) => !!sessions.get(session)?.busy })
}

export function bindAddress(env: Env) {
  return { port: Number(env.PORT || 8788), host: env.HOST || '127.0.0.1' }
}

export function startBridge(env: Env) {
  return createBridge(env).listen(bindAddress(env))
}
