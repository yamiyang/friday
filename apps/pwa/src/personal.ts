import { z } from 'zod'
import type { Connection } from './Dialogs'

const capabilityId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
const grants = z
  .array(capabilityId)
  .max(12)
  .refine((ids) => new Set(ids).size === ids.length)
const resources = z
  .array(z.object({ id: capabilityId, name: z.string().min(1).max(80) }))
  .max(12)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length)
const profile = z.object({
  id: z.union([z.literal('default'), z.uuid()]),
  name: z.string().min(1).max(40),
  gender: z.string().max(20),
  persona: z.string().max(2000),
  memory: z.string().max(4000).optional(),
  autoMemory: z.boolean().optional(),
  modelMemory: z.boolean().optional(),
  skills: grants.optional(),
  mcp: grants.optional(),
})
const provider = z.object({ baseURL: z.string(), model: z.string() })
export const summary = z.object({
  session: z.uuid(),
  preview: z.string(),
  updatedAt: z.int().nonnegative(),
})
const state = z.object({
  history: z.record(z.string(), summary).optional(),
  model: provider.nullable(),
  agents: z
    .array(profile)
    .max(21)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
  catalog: z.object({ skills: resources, mcp: resources }).optional(),
  local: z
    .object({ exec: z.boolean(), trust: z.boolean(), workspace: z.string().optional() })
    .optional(),
  agent: z.enum(['linked', 'available']).optional(),
})
export type PersonalState = z.infer<typeof state>
export type AgentProfile = z.infer<typeof profile>

// Preserve the avatar used by the first local Agent and the standalone gateway.
export const agentSeed = (id: string) => (id === 'default' || id === 'agent' ? 'friday-agent' : id)

function token(): string {
  const key = 'friday.personal.v1'
  const saved = localStorage.getItem(key)
  if (saved) return saved
  const value = crypto.randomUUID()
  localStorage.setItem(key, value)
  return value
}

// No configuration or credentials in URLs, caches, or invitations.
export function postPersonal(action: string, body: object, signal: AbortSignal, ticket?: string) {
  return fetch('/local/v1/' + action, {
    method: 'POST',
    mode: 'same-origin',
    referrerPolicy: 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token(),
      ...(ticket && { 'X-Friday-Link': ticket }),
    },
    body: JSON.stringify(body),
    signal,
  })
}

async function local(action: string, body: object, ticket?: string): Promise<PersonalState> {
  const response = await postPersonal(action, body, AbortSignal.timeout(12000), ticket)
  if (!response.ok) throw new Error('Local settings unavailable')
  return state.parse(await response.json())
}
// Share the in-flight read across effect replays. Never cache credentials or a failed response.
let loading: Promise<PersonalState> | undefined
const link = /^#\/link\?ticket=([\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12})$/
export function loadPersonal() {
  if (loading) return loading
  const ticket = link.exec(location.hash)?.[1]
  if (ticket) history.replaceState(history.state, '', location.href.split('#', 1)[0])
  loading = local('state', {}, ticket).finally(() => {
    loading = undefined
  })
  return loading
}
export function inheritModel() {
  return local('inherit', {})
}
export function saveModel(config: z.infer<typeof provider> & { apiKey?: string }) {
  return local('model', config)
}
export function saveAgent(op: 'create' | 'update', agent: AgentProfile) {
  return local('agents', { op, agent })
}
export function deleteAgent(id: string) {
  return local('agents', { op: 'delete', id })
}
export function resetModel() {
  return local('reset', {})
}

// IDs from a previous configuration do not grant access to unavailable resources.
export function availableGrants(
  catalog: PersonalState['catalog'],
  kind: 'skills' | 'mcp',
  ids: string[],
) {
  return ids.filter((id) => catalog?.[kind].some((item) => item.id === id))
}

export function localConnection(
  settings: PersonalState,
  profile: AgentProfile,
): Connection | undefined {
  if (!settings.model) return
  const tools: string[] = []
  if (settings.local) {
    tools.push('fs.read', 'fs.write')
    if (settings.local.exec) tools.push('sandbox.exec')
  }
  for (const id of availableGrants(settings.catalog, 'mcp', profile.mcp ?? []))
    tools.push('mcp.' + id)
  return {
    config: {
      url: location.origin + '/local/' + profile.id,
      token: token(),
      personal: true,
    },
    info: { name: profile.name, model: settings.model.model, tools: [...tools, 'introspect'] },
  }
}
