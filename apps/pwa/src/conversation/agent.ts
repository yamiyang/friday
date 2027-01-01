export type AgentConfig = { url: string; token: string; personal?: true }
export type AgentInfo = { name: string; model?: string; tools: string[] }
// Messages differ by kind, never by what the agent was doing. Names, notes and
// explanations arrive with the message and are shown as they are.
export type AgentEvent =
  | { type: 'thinking' }
  | { type: 'reasoning' | 'text' | 'system'; text: string }
  | {
      type: 'tool' | 'approval'
      id: string
      name: string
      args: Record<string, string>
      title?: string
      note?: string
    }
  | { type: 'result'; id: string; name: string; result: string; failed?: true }
  | ({ type: 'start' } & import('@friday/schema').TurnIds)
  | { type: 'reset' }
  | { type: 'done'; used: number; steps: number }
  | { type: 'done'; output: string }
  | { type: 'error'; code: string; text?: string; retry?: true; resume?: string }

// Local failures never include response bodies, exception strings or credentials.
const failures = {
  INVALID_ENDPOINT: 'Use HTTPS or a loopback URL without credentials, query or fragment.',
  INVALID_RESPONSE: 'Invalid agent response.',
  TRUNCATED_RESPONSE: 'Invalid agent response. Stream ended before completion.',
  UNAUTHORIZED: 'Check the agent token.',
  FORBIDDEN: 'Check the agent token.',
  BUSY: 'Agent is busy.',
  HISTORY_UNAVAILABLE: 'Could not save this conversation.',
  APPROVAL_EXPIRED: 'Approval has expired.',
  HTTP_ERROR: 'Agent request failed.',
  INVALID_APPROVAL: 'Invalid approval.',
  INVALID_REQUEST: 'Invalid agent request.',
  TIMEOUT: 'Agent request timed out.',
  NETWORK: 'Could not reach the agent.',
}
class AgentError extends Error {
  readonly code: keyof typeof failures
  constructor(code: keyof typeof failures) {
    super(failures[code])
    this.code = code
  }
}
export function agentErrorCode(error: unknown) {
  return error instanceof AgentError ? error.code : 'NETWORK'
}

function invalid(): never {
  throw new AgentError('INVALID_RESPONSE')
}

function endpoint({ url, token }: AgentConfig) {
  // Inspect the raw path first. URL normalization would silently consume "..".
  if (
    !/^https?:\/\/[^\s/@?#\\]+(?:\/[a-zA-Z0-9._~-]+)*\/?$/i.test(url) ||
    /\/\.{1,2}(?:\/|$)/.test(url) ||
    !URL.canParse(url)
  ) {
    throw new AgentError('INVALID_ENDPOINT')
  }
  const base = new URL(url)
  if (
    base.protocol !== 'https:' &&
    !/^(?:localhost|\[::1\]|127(?:\.\d+){3})$/.test(base.hostname)
  ) {
    throw new AgentError('INVALID_ENDPOINT')
  }
  if (!/^[!-~]{32,}$/.test(token)) throw new AgentError('UNAUTHORIZED')
  return base.href.replace(/\/$/, '')
}

function object(data: unknown): data is Record<string, unknown> {
  return data !== null && typeof data === 'object' && !Array.isArray(data)
}

function label(data: unknown): data is string {
  return typeof data === 'string' && data.trim().length > 0
}

// A fetch implementation can delay rejecting an aborted request before headers arrive.
// Always release the waiting UI on cancellation, including for a silent transport.
async function fetchHeaders(url: string, init: RequestInit & { signal: AbortSignal }) {
  const { signal } = init
  let abort!: () => void
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([fetch(url, init), interrupted])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

type Action = 'info' | 'approve' | 'run' | 'attach' | 'stop'
async function request<T>(
  config: AgentConfig,
  action: Action,
  body: object | undefined,
  signal: AbortSignal | undefined,
  read: (response: Response, active: AbortSignal) => Promise<T>,
  absent?: T,
): Promise<T> {
  const url = endpoint(config) + '/v1/' + action
  // The agent decides how long a turn may take and how much it may say.
  const streamed = action === 'run' || action === 'attach'
  const timeout = streamed ? undefined : AbortSignal.timeout(12_000)
  const active = AbortSignal.any([signal, timeout].filter((s) => s !== undefined))
  try {
    active.throwIfAborted()
    const response = await fetchHeaders(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + config.token,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: JSON.stringify(body),
      signal: active,
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: config.personal ? 'same-origin' : 'no-referrer',
    })
    if (response.status === 401) throw new AgentError('UNAUTHORIZED')
    if (response.status === 403) throw new AgentError('FORBIDDEN')
    if (action === 'attach' && response.status === 404) return absent as T
    if (response.status === 409)
      throw new AgentError(action === 'approve' ? 'APPROVAL_EXPIRED' : 'BUSY')
    if (response.status === 503 && config.personal) {
      const error = await readJson(response, active).catch(() => null)
      if (object(error) && error.error === 'HISTORY_UNAVAILABLE')
        throw new AgentError('HISTORY_UNAVAILABLE')
    }
    if (!response.ok) throw new AgentError('HTTP_ERROR')
    const mime = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
    if (mime !== (streamed ? 'application/x-ndjson' : 'application/json')) invalid()
    return await read(response, active)
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Agent request cancelled.', 'AbortError')
    if (timeout?.aborted) throw new AgentError('TIMEOUT')
    if (error instanceof AgentError) throw error
    throw new AgentError('NETWORK')
  }
}

export function probe(config: AgentConfig, signal?: AbortSignal): Promise<AgentInfo> {
  return request(config, 'info', undefined, signal, async (response, active) => {
    const data: unknown = await readJson(response, active)
    if (
      !object(data) ||
      !label(data.name) ||
      (data.model !== undefined && !label(data.model)) ||
      !Array.isArray(data.tools) ||
      !data.tools.every(label)
    )
      invalid()
    return {
      name: data.name,
      ...(data.model === undefined ? {} : { model: data.model }),
      tools: data.tools,
    }
  })
}

function uuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value)
  )
}

export async function approve(
  config: AgentConfig,
  session: string,
  id: string,
  allow: boolean,
): Promise<void> {
  if (!uuid(session) || !uuid(id) || typeof allow !== 'boolean')
    throw new AgentError('INVALID_APPROVAL')
  await request(config, 'approve', { session, id, allow }, undefined, async (response, active) => {
    const data: unknown = await readJson(response, active)
    if (!object(data) || data.ok !== true) invalid()
  })
}

async function* chunks(response: Response, signal: AbortSignal, remaining: number) {
  if (!response.body) invalid()
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const cancel = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (value && (remaining -= value.byteLength) < 0) invalid()
      let text: string
      try {
        text = decoder.decode(value, { stream: !done })
      } catch {
        invalid()
      }
      if (text) yield text
      if (done) return
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    invalid()
  }
}

async function readJson(response: Response, signal: AbortSignal) {
  let text = ''
  for await (const part of chunks(response, signal, 64 * 1024)) text += part
  return parse(text)
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function eventFrom(line: string): AgentEvent | undefined {
  const data = parse(line)
  if (!object(data)) invalid()
  const { type, id, name, args, text, result, used, steps, code, title, note } = data
  switch (type) {
    case 'start': {
      const { turnId, userId, messageId, createdAt } = data
      if (!uuid(turnId) || !uuid(userId) || !uuid(messageId) || !count(createdAt)) invalid()
      return { type, turnId, userId, messageId, createdAt }
    }
    case 'reset':
      return { type }
    case 'thinking':
      return { type }
    case 'text':
    case 'reasoning':
    case 'system':
      if (typeof text !== 'string') invalid()
      // Some compatible providers emit empty role or finish deltas. Spaces still carry content.
      return text === '' ? undefined : { type, text }
    case 'tool':
    case 'approval':
    case 'result':
      if (!uuid(id) || !label(name)) invalid()
      if (type === 'result') {
        if (typeof result !== 'string') invalid()
        return { type, id, name, result, ...(data.failed === true && { failed: true as const }) }
      }
      if (!object(args) || !Object.values(args).every((value) => typeof value === 'string'))
        invalid()
      return {
        type,
        id,
        name,
        args: args as Record<string, string>,
        ...(label(title) && { title }),
        ...(label(note) && { note }),
      }
    case 'done':
      if (label(data.output)) return { type, output: data.output }
      if (!count(used) || !count(steps)) invalid()
      return { type, used, steps }
    case 'error':
      if (typeof code !== 'string' || !/^[A-Z][A-Z_]{0,63}$/.test(code)) invalid()
      return {
        type,
        code,
        ...(label(text) && { text }),
        ...(data.retry === true && { retry: true as const }),
        ...(label(data.resume) && { resume: data.resume }),
      }
    default:
      invalid()
  }
}

async function readEvents(
  response: Response,
  active: AbortSignal,
  onEvent: (event: AgentEvent) => void,
) {
  let pending = ''
  const dispatch = (line: string) => {
    active.throwIfAborted()
    if (!line.trim()) return false
    const event = eventFrom(line)
    if (!event) return false
    onEvent(event)
    return event.type === 'error' || event.type === 'done'
  }
  for await (const part of chunks(response, active, Infinity)) {
    const lines = part.split('\n')
    lines[0] = pending + lines[0]
    pending = lines.pop()!
    for (const line of lines) if (dispatch(line)) return
  }
  if (!dispatch(pending)) throw new AgentError('TRUNCATED_RESPONSE')
}

export async function runAgent(
  config: AgentConfig,
  session: string,
  message: string,
  onEvent: (event: AgentEvent) => void,
  signal: AbortSignal,
  parts?: readonly import('@friday/schema').Part[],
): Promise<void> {
  if (!uuid(session) || !label(message) || message.length > (config.personal ? 4096 : 12000))
    throw new AgentError('INVALID_REQUEST')
  await request(
    config,
    'run',
    {
      session,
      message,
      ...(config.personal ? { requestId: crypto.randomUUID() } : {}),
      ...(parts?.length ? { parts } : {}),
    },
    signal,
    (response, active) => readEvents(response, active, onEvent),
  )
}

/** Follow a running reply from its latest draft and pending control. */
export async function attachAgent(
  config: AgentConfig,
  session: string,
  onEvent: (event: AgentEvent) => void,
  signal: AbortSignal,
): Promise<boolean> {
  if (!uuid(session)) throw new AgentError('INVALID_REQUEST')
  return request(
    config,
    'attach',
    { session },
    signal,
    async (response, active) => {
      await readEvents(response, active, onEvent)
      return true
    },
    false,
  )
}

export async function stopAgent(config: AgentConfig, session: string): Promise<void> {
  if (!uuid(session)) throw new AgentError('INVALID_REQUEST')
  await request(config, 'stop', { session }, undefined, async (response, active) => {
    const data: unknown = await readJson(response, active)
    if (!object(data) || data.ok !== true) invalid()
  })
}
