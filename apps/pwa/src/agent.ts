export type AgentConfig = { url: string; token: string; personal?: true }
export type AgentInfo = { name: string; model: string; tools: string[] }
export type AgentEvent =
  | { type: 'thinking' }
  | { type: 'reasoning' | 'text'; text: string }
  | { type: 'tool' | 'approval'; id: string; name: string; args: Record<string, string> }
  | { type: 'result'; id: string; name: string; result: string }
  | { type: 'done'; used: number; steps: number }
  | { type: 'error'; code: string }

class AgentError extends Error {}
function invalid(): never {
  throw new AgentError('Invalid agent response.')
}

function endpoint({ url, token }: AgentConfig) {
  // Inspect the raw path first. URL normalization would silently consume "..".
  if (
    !/^https?:\/\/[^\s/@?#\\]+(?:\/[a-zA-Z0-9._~-]+)*\/?$/i.test(url) ||
    /\/\.{1,2}(?:\/|$)/.test(url) ||
    !URL.canParse(url)
  ) {
    throw new AgentError('Use HTTPS or a loopback URL without credentials, query or fragment.')
  }
  const base = new URL(url)
  if (
    base.protocol !== 'https:' &&
    !/^(?:localhost|\[::1\]|127(?:\.\d+){3})$/.test(base.hostname)
  ) {
    throw new AgentError('Use HTTPS or a loopback URL.')
  }
  if (!/^[!-~]{32,}$/.test(token)) throw new AgentError('Check the agent token.')
  return base.href.replace(/\/$/, '')
}

function object(data: unknown): data is Record<string, unknown> {
  return data !== null && typeof data === 'object' && !Array.isArray(data)
}

function label(data: unknown): data is string {
  return typeof data === 'string' && data.trim().length > 0
}

async function request<T>(
  config: AgentConfig,
  action: 'info' | 'approve' | 'run',
  body: object | undefined,
  signal: AbortSignal | undefined,
  read: (response: Response, active: AbortSignal) => Promise<T>,
): Promise<T> {
  const url = endpoint(config) + '/v1/' + action
  const timeout = AbortSignal.timeout(action === 'run' ? 195_000 : 12_000)
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    active.throwIfAborted()
    const response = await fetch(url, {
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
    if (response.status === 401 || response.status === 403)
      throw new AgentError('Check the agent token.')
    if (response.status === 409)
      throw new AgentError(action === 'approve' ? 'Approval has expired.' : 'Agent is busy.')
    if (!response.ok) throw new AgentError('Agent request failed.')
    const mime = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
    if (mime !== (action === 'run' ? 'application/x-ndjson' : 'application/json')) invalid()
    return await read(response, active)
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Agent request cancelled.', 'AbortError')
    if (timeout.aborted) throw new AgentError('Agent request timed out.')
    if (error instanceof AgentError) throw error
    throw new AgentError('Could not reach the agent.')
  }
}

export function probe(config: AgentConfig, signal?: AbortSignal): Promise<AgentInfo> {
  return request(config, 'info', undefined, signal, async (response, active) => {
    const data: unknown = await readJson(response, active)
    if (
      !object(data) ||
      !label(data.name) ||
      !label(data.model) ||
      !Array.isArray(data.tools) ||
      !data.tools.every(label)
    )
      invalid()
    return { name: data.name, model: data.model, tools: data.tools }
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
    throw new AgentError('Invalid approval.')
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

function eventFrom(line: string): AgentEvent {
  const data = parse(line)
  if (!object(data)) invalid()
  const { type, id, name, args, text, result, used, steps, code } = data
  switch (type) {
    case 'thinking':
      return { type }
    case 'text':
    case 'reasoning':
      if (typeof text !== 'string' || !text) invalid()
      return { type, text }
    case 'tool':
    case 'approval':
    case 'result':
      if (!uuid(id) || !label(name)) invalid()
      if (type === 'result') {
        if (typeof result !== 'string') invalid()
        return { type, id, name, result }
      }
      if (!object(args) || !Object.values(args).every((value) => typeof value === 'string'))
        invalid()
      return { type, id, name, args: args as Record<string, string> }
    case 'done':
      if (!count(used) || !count(steps)) invalid()
      return { type, used, steps }
    case 'error':
      if (
        code !== 'DENIED' &&
        code !== 'TIMEOUT' &&
        code !== 'RUN_FAILED' &&
        code !== 'OUTPUT_LIMIT'
      )
        invalid()
      return { type, code }
    default:
      invalid()
  }
}

export async function runAgent(
  config: AgentConfig,
  session: string,
  message: string,
  onEvent: (event: AgentEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  if (!uuid(session) || !label(message) || message.length > 12000)
    throw new AgentError('Invalid agent request.')
  await request(config, 'run', { session, message }, signal, async (response, active) => {
    let pending = ''
    const dispatch = (line: string) => {
      active.throwIfAborted()
      if (!line.trim()) return false
      const event = eventFrom(line)
      onEvent(event)
      return event.type === 'error' || event.type === 'done'
    }
    for await (const part of chunks(response, active, 2 * 1024 * 1024)) {
      const lines = part.split('\n')
      lines[0] = pending + lines[0]
      pending = lines.pop()!
      for (const line of lines) if (dispatch(line)) return
    }
    if (!dispatch(pending)) invalid()
  })
}
