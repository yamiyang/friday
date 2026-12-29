import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'
import type { Body, BodyRequest, BodyStatus, FridayOptions } from '@friday/agent'

const modern = '2026-07-28'
const legacy = '2025-11-25'
const maxCatalog = 128 * 1024
const maxMessage = 64 * 1024
const maxContent = 24 * 1024
const clientInfo = { name: 'friday-chat', version: '1.0.0' }

type Label = { id: string; name: string }
type Endpoint = Label & {
  url: string
  tool: string
  fields: string[]
  protocolVersion?: typeof modern | typeof legacy
}
export type Catalog = { skills: (Label & { instructions: string })[]; mcp: Endpoint[] }

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw Error('INVALID_CAPABILITIES')
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function text(value: unknown, limit: number): string {
  requireValid(
    typeof value === 'string' && value.trim() && value.length <= limit && !value.includes('\0'),
  )
  return value
}
function keys(value: Record<string, unknown>, allowed: string[]) {
  requireValid(Object.keys(value).every((key) => allowed.includes(key)))
}
function list(entries: unknown, otherKeys: string[]) {
  requireValid(Array.isArray(entries) && entries.length <= 12)
  const ids = new Set<string>()
  return entries.map((item: unknown) => {
    requireValid(object(item))
    keys(item, ['id', 'name', ...otherKeys])
    const { id } = item
    requireValid(typeof id === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(id) && !ids.has(id))
    ids.add(id)
    return { id, name: text(item.name, 80), item }
  })
}
function endpoints(entries: unknown): Endpoint[] {
  return list(entries, ['url', 'tool', 'fields', 'protocolVersion']).map(({ id, name, item }) => {
    const url = text(item.url, 2048)
    requireValid(
      /^https?:\/\/[^/]/.test(url) && !/[\s\\?#]/.test(url) && !url.split('/')[2]!.includes('@'),
    )
    const parsed = URL.parse(url)
    requireValid(
      parsed &&
        (parsed.protocol === 'https:' ||
          ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)),
    )
    const tool = text(item.tool, 128)
    requireValid(/^[a-zA-Z0-9_.-]+$/.test(tool))
    const { fields, protocolVersion } = item
    requireValid(
      Array.isArray(fields) && fields.length <= 16 && new Set(fields).size === fields.length,
    )
    requireValid(
      fields.every(
        (key) =>
          typeof key === 'string' &&
          /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key) &&
          !['constructor', 'prototype'].includes(key),
      ),
    )
    requireValid(
      protocolVersion === undefined || protocolVersion === modern || protocolVersion === legacy,
    )
    return { id, name, url, tool, fields: [...fields], ...(protocolVersion && { protocolVersion }) }
  })
}

export function readCatalog(home: string): Catalog {
  try {
    const file = join(home, 'capabilities.json')
    const before = lstatSync(file, { throwIfNoEntry: false })
    if (!before) return { skills: [], mcp: [] }
    requireValid(before.isFile() && before.nlink === 1 && before.size <= maxCatalog)
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const after = fstatSync(fd)
      requireValid(before.dev === after.dev && before.ino === after.ino)
      const bytes = Buffer.alloc(before.size + 1)
      const count = readSync(fd, bytes)
      requireValid(count === before.size)
      const input: unknown = JSON.parse(
        new TextDecoder('utf8', { fatal: true }).decode(bytes.subarray(0, count)),
      )
      requireValid(object(input))
      keys(input, ['skills', 'mcp'])
      const { skills = [], mcp = [] } = input
      return {
        skills: list(skills, ['instructions']).map(({ id, name, item }) => ({
          id,
          name,
          instructions: text(item.instructions, 2000),
        })),
        mcp: endpoints(mcp),
      }
    } finally {
      closeSync(fd)
    }
  } catch {
    throw Error('INVALID_CAPABILITIES')
  }
}

// Every dispatch is a single approved action. Do not retry or negotiate by repeating tools/call.
async function readReply(response: Response, id: string, signal: AbortSignal) {
  const mime = response.headers.get('content-type')?.split(';')[0]!.trim().toLowerCase()
  if (!response.ok || mime !== 'application/json' || !response.body) {
    await response.body?.cancel()
    throw Error('MCP_RESPONSE')
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>(),
    { signal },
  )) {
    size += chunk.length
    requireValid(size <= maxMessage)
    chunks.push(chunk)
  }
  signal.throwIfAborted()
  const rpc: unknown = JSON.parse(
    new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)),
  )
  requireValid(
    object(rpc) &&
      rpc.jsonrpc === '2.0' &&
      rpc.id === id &&
      !('error' in rpc) &&
      object(rpc.result),
  )
  return rpc.result
}
function render(result: Record<string, unknown>) {
  requireValid(result.resultType === undefined || result.resultType === 'complete')
  if (result.isError === true) return 'MCP_TOOL_ERROR'
  requireValid(
    (result.isError === undefined || result.isError === false) && Array.isArray(result.content),
  )
  const output = result.content
    .map((block: unknown) => {
      requireValid(object(block) && block.type === 'text' && typeof block.text === 'string')
      return block.text
    })
    .join('\n')
  requireValid(!output.includes('\0') && Buffer.byteLength(output) <= maxContent)
  return output
}
async function call(
  entry: Endpoint,
  args: Record<string, string>,
  signal: AbortSignal,
  transport: typeof fetch,
) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  const request = (rpc: object) => {
    signal.throwIfAborted()
    return transport(entry.url, {
      method: 'POST',
      headers: { ...headers },
      body: JSON.stringify(rpc),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    })
  }
  async function rpc(method: string, params: object) {
    const id = randomUUID()
    const response = await request({ jsonrpc: '2.0', id, method, params })
    const result = await readReply(response, id, signal)
    return { result, headers: response.headers }
  }
  const params = { name: entry.tool, arguments: args }
  if (entry.protocolVersion !== legacy) {
    headers['mcp-protocol-version'] = modern
    headers['mcp-method'] = 'tools/call'
    headers['mcp-name'] = entry.tool
    const _meta = {
      'io.modelcontextprotocol/protocolVersion': modern,
      'io.modelcontextprotocol/clientInfo': clientInfo,
      'io.modelcontextprotocol/clientCapabilities': {},
    }
    return render((await rpc('tools/call', { ...params, _meta })).result)
  }

  // Older servers allocate a session during initialize. Never share it across actions.
  const init = await rpc('initialize', { protocolVersion: legacy, capabilities: {}, clientInfo })
  requireValid(
    init.result.protocolVersion === legacy &&
      object(init.result.capabilities) &&
      object(init.result.capabilities.tools),
  )
  headers['mcp-protocol-version'] = legacy
  const session = init.headers.get('mcp-session-id')
  if (session !== null) {
    requireValid(/^[!-~]{1,512}$/.test(session))
    headers['mcp-session-id'] = session
  }
  try {
    const ready = await request({ jsonrpc: '2.0', method: 'notifications/initialized' })
    await ready.body?.cancel()
    requireValid(ready.status === 202)
    return render((await rpc('tools/call', params)).result)
  } finally {
    if (session && !signal.aborted) {
      try {
        const response = await transport(entry.url, {
          method: 'DELETE',
          headers,
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
        })
        await response.body?.cancel()
      } catch {
        // Session cleanup is best effort and cannot undo a completed tool call.
      }
    }
  }
}

type Receipt = { fingerprint: string; status: BodyStatus }
const digest = /^[a-f0-9]{64}$/
function scopeKey(scope: BodyRequest['scope']) {
  const parts = [scope.tenant, scope.workspace, scope.principal, scope.session]
  requireValid([...parts, scope.run].every((part) => typeof part === 'string' && part.trim()))
  return JSON.stringify(parts)
}

export function bindMcp(
  entries: Catalog['mcp'],
  signal: AbortSignal | (() => AbortSignal),
  transport: typeof fetch = fetch,
): Pick<FridayOptions, 'body' | 'tools' | 'grants'> {
  const pinned = endpoints(entries)
  if (!pinned.length) return {}
  const tools = pinned.map(({ id, fields }) => ({
    name: 'mcp.' + id,
    fields: [...fields],
    approval: true,
    write: true,
  }))
  const grants = tools.map((item) => item.name)
  const byName = new Map(pinned.map((item) => ['mcp.' + item.id, item]))
  const bodyId = 'mcp@1:' + randomUUID()
  const ledger = new Map<string, Receipt>()
  let owner: string | undefined
  let run: string
  let active: { id: string; stop: AbortController } | undefined
  const body: Body = {
    id: bodyId,
    async capabilities(scope) {
      const key = scopeKey(scope)
      owner ??= key
      requireValid(owner === key)
      run = scope.run
      return [...byName.keys()]
    },
    async *execute(request, executionSignal) {
      const { scope, action, operationId, executionId, manifestDigest } = request
      requireValid(
        !active && request.version === 1 && request.bodyId === bodyId && request.attempt === 1,
      )
      requireValid(
        scopeKey(scope) === owner &&
          scope.run === run &&
          digest.test(operationId) &&
          digest.test(manifestDigest) &&
          executionId === operationId + '/1',
      )
      const entry = byName.get(action.name)
      const args = action.args
      requireValid(entry && object(args) && Object.keys(args).length === entry.fields.length)
      requireValid(
        entry.fields.every(
          (key) =>
            Object.hasOwn(args, key) && typeof args[key] === 'string' && !args[key].includes('\0'),
        ),
      )
      requireValid(Buffer.byteLength(JSON.stringify(args)) <= maxContent)
      const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex')
      const previous = ledger.get(executionId)
      let status: BodyStatus
      if (previous) {
        requireValid(previous.fingerprint === fingerprint)
        status = previous.status
      } else {
        // Do not discard a receipt and accidentally repeat a write under the same execution ID.
        requireValid(ledger.size < 256)
        const stop = new AbortController()
        const turn = typeof signal === 'function' ? signal() : signal
        const deadline = AbortSignal.any([
          turn,
          executionSignal,
          stop.signal,
          AbortSignal.timeout(30000),
        ])
        active = { id: executionId, stop }
        ledger.set(executionId, { fingerprint, status: { executionId, status: 'running' } })
        try {
          const result = await call(entry, structuredClone(args), deadline, transport)
          status = { executionId, status: 'completed', result }
        } catch {
          status = { executionId, status: deadline.aborted ? 'cancelled' : 'failed' }
        } finally {
          active = undefined
        }
        ledger.set(executionId, { fingerprint, status })
      }
      if (status.status === 'completed')
        yield { executionId, type: 'completed', result: status.result }
      else yield { executionId, type: 'failed', retryable: false }
    },
    async cancel(id) {
      if (active?.id === id) active.stop.abort()
    },
    async inspect(executionId) {
      return structuredClone(ledger.get(executionId)?.status ?? { executionId, status: 'unknown' })
    },
  }
  return { body, tools, grants }
}
