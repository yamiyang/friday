import { randomUUID } from 'node:crypto'
import type { Body, BodyRequest, FridayOptions } from '@friday/agent'
import { LocalBody } from '@friday/body'
import { bindMcp, type Catalog } from './capabilities'

type Scope = BodyRequest['scope']
type Options = Pick<FridayOptions, 'body' | 'scope' | 'reviewReads' | 'grants' | 'tools'>

export function execution(
  root: string | undefined,
  exec: boolean,
  mcp: Catalog['mcp'],
  signal: () => AbortSignal,
  mcpTransport?: typeof fetch,
): Options {
  const scope = {
    tenant: 'local',
    workspace: 'workspace',
    principal: 'user',
    session: randomUUID(),
    run: randomUUID(),
  }
  const routes = new Map<string, Body>()
  const tools: NonNullable<Options['tools']> = []
  let local: LocalBody | undefined
  if (root !== undefined) {
    if (!root.trim()) throw Error('INVALID_ROOT')
    local = new LocalBody({ scope, root, exec })
    routes.set('fs.read', local)
    routes.set('fs.write', local)
    if (exec) {
      routes.set('sandbox.exec', local)
      tools.push({ name: 'sandbox.exec', fields: ['command'], approval: true, write: true })
    }
  }
  const remote = bindMcp(mcp, signal, mcpTransport)
  if (remote.body) {
    for (const tool of remote.tools!) {
      routes.set(tool.name, remote.body)
      tools.push(tool)
    }
  }
  if (!routes.size) return {}

  const id = 'chat@1:' + randomUUID()
  const delegates = [...new Set(routes.values())]
  // The SDK appends a turn number to the session's initial run ID.
  const runs = new RegExp('^' + scope.run + '(?:/[1-9][0-9]*)?$')
  let run: string | undefined
  function checkScope(candidate: Scope) {
    if (
      candidate.tenant !== scope.tenant ||
      candidate.workspace !== scope.workspace ||
      candidate.principal !== scope.principal ||
      candidate.session !== scope.session ||
      typeof candidate.run !== 'string' ||
      !runs.test(candidate.run)
    )
      throw Error('DENIED')
  }

  // Receipts live in the delegates. Keep only routing and pre-dispatch cancellations here.
  const owners = new Map<string, Body | null>()
  function owner(key: string) {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}\/[1-9][0-9]{0,15}$/.test(key))
      throw Error('INVALID_REQUEST')
    return owners.get(key)
  }
  function reserve(key: string, target: Body | null) {
    // Never evict a write and then allow the same ID to run on a different delegate.
    if (owners.size >= 256) throw Error('FULL')
    owners.set(key, target)
  }
  const body: Body = {
    id,
    async capabilities(candidate) {
      checkScope(candidate)
      const next = candidate.run
      const names = await Promise.all(delegates.map((delegate) => delegate.capabilities(candidate)))
      run = next
      return names.flat()
    },
    async *execute(request, runtime) {
      checkScope(request.scope)
      const { executionId } = request
      const target = routes.get(request.action.name)
      if (!target || request.bodyId !== id || request.scope.run !== run) throw Error('DENIED')
      const previous = owner(executionId)
      if (previous === undefined) reserve(executionId, target)
      else if (previous !== target) throw Error('CONFLICT')
      // bindMcp already combines the turn and runtime signals at dispatch.
      const stop = target === local ? AbortSignal.any([runtime, signal()]) : runtime
      yield* target.execute({ ...request, bodyId: target.id }, stop)
    },
    async cancel(key) {
      const target = owner(key)
      if (target === undefined) reserve(key, null)
      else await target?.cancel(key)
    },
    async inspect(executionId) {
      const target = owner(executionId)
      if (target) return target.inspect(executionId)
      return { executionId, status: target === null ? 'cancelled' : 'unknown' }
    },
  }
  return { scope: { ...scope }, body, reviewReads: true, grants: [...routes.keys()], tools }
}
