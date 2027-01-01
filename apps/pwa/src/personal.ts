import { z } from 'zod'
import type { Connection } from './Dialogs'

const profile = z.object({
  id: z.union([z.literal('default'), z.uuid()]),
  name: z.string().min(1),
  gender: z.string(),
  persona: z.string(),
})
const provider = z.object({ baseURL: z.string(), model: z.string() })
const planProvider = z.object({
  id: z.string(),
  label: z.string(),
  title: z.string(),
  description: z.string(),
  origin: z.url(),
})
const planAccount = z.object({ provider: z.string(), id: z.string(), label: z.string() })
const planSelection = z.object({ provider: z.string(), account: z.string(), model: z.string() })
export type PlanProviderInfo = z.infer<typeof planProvider>
export type PlanSelection = z.infer<typeof planSelection>
export const summary = z.object({
  session: z.uuid(),
  preview: z.string(),
  updatedAt: z.int().nonnegative(),
})
const state = z.object({
  history: z.record(z.string(), summary).optional(),
  model: provider.nullable(),
  plans: z.record(z.string(), planSelection).optional(),
  agents: z
    .array(profile)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
  agent: z.enum(['linked', 'available']).optional(),
})
export type PersonalState = z.infer<typeof state>
export type AgentProfile = z.infer<typeof profile>
const body = z.object({
  name: z.string(),
  type: z.enum(['local', 'docker', 'ssh', 'remote']),
  target: z.string().optional(),
  available: z.boolean(),
  terminal: z.boolean(),
  root: z.string().optional(),
  policy: z
    .discriminatedUnion('relationship', [
      z.object({ relationship: z.literal('none') }),
      z.object({ relationship: z.literal('private') }),
      z.object({ relationship: z.literal('shared') }),
      z.object({ relationship: z.literal('borrowed'), expiresAt: z.int().nonnegative() }),
    ])
    .nullable(),
  active: z.boolean(),
})
const bodies = z.object({ bodies: z.array(body) })
export type BodySettings = z.infer<typeof body>
const composer = z.object({
  effort: z.enum(['low', 'medium', 'high']).optional(),
  context: z.object({ used: z.int().nonnegative(), limit: z.int().nonnegative() }).optional(),
  bodies: z.array(
    body.pick({ name: true, type: true, active: true, available: true }).extend({
      relationship: z.enum(['none', 'shared', 'private', 'borrowed']).nullable(),
    }),
  ),
})
export type ComposerState = z.infer<typeof composer>

export async function loadComposerState(
  agent: string,
  session: string | undefined,
  signal: AbortSignal,
) {
  const res = await postPersonal('composer', { agent, session }, signal)
  if (!res.ok) throw Error('Composer state unavailable')
  return composer.parse(await res.json())
}

export type BodyMode = NonNullable<BodySettings['policy']>['relationship']

// Preserve the avatar used by the first local Agent and the standalone gateway.
export const agentSeed = (id: string) => (id === 'default' || id === 'agent' ? 'friday-agent' : id)

export function personalToken(): string {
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
      Authorization: 'Bearer ' + personalToken(),
      ...(ticket && { 'X-Friday-Link': ticket }),
    },
    body: JSON.stringify(body),
    signal,
  })
}

/** An open stream from the host, for as long as the page follows it. */
export function readPersonal(action: string, signal: AbortSignal) {
  return fetch('/local/v1/' + action, {
    mode: 'same-origin',
    referrerPolicy: 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + personalToken() },
    signal,
  })
}

export async function request(action: string, input: object, ticket?: string): Promise<unknown> {
  const response = await postPersonal(action, input, AbortSignal.timeout(12000), ticket)
  if (!response.ok) throw new Error('Local settings unavailable')
  return response.json()
}
async function local(action: string, input: object, ticket?: string): Promise<PersonalState> {
  return state.parse(await request(action, input, ticket))
}
// The CLI can change these too, so read them again each time the panel opens.
export async function loadBodies(agent: string): Promise<BodySettings[]> {
  return bodies.parse(await request('body', { agent })).bodies
}
export async function transferBody(
  agent: string,
  body: string,
  relationship: BodyMode,
  hours?: number,
): Promise<BodySettings[]> {
  const input = { agent, body, relationship, ...(hours && { hours }) }
  return bodies.parse(await request('body', input)).bodies
}
export async function loadPlanProviders(): Promise<PlanProviderInfo[]> {
  const parsed = z.object({ providers: z.array(planProvider) }).parse(
    await request('plans', { op: 'providers' }),
  )
  return parsed.providers
}
export async function loadPlanAccounts() {
  const parsed = z.object({ accounts: z.array(planAccount) }).parse(
    await request('plans', { op: 'list' }),
  )
  return parsed.accounts
}
// Share the in-flight read across effect replays. Never cache credentials or a failed response.
let loading: Promise<PersonalState> | undefined
const link = /^#\/link\?ticket=([\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12})$/
export function loadPersonal(owner?: { key: string; name: string }) {
  if (loading) return loading
  const ticket = link.exec(location.hash)?.[1]
  if (ticket) history.replaceState(history.state, '', location.href.split('#', 1)[0])
  loading = local('state', owner ? { owner } : {}, ticket).finally(() => {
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
export function saveAgent(op: 'create', agent: AgentProfile) {
  return local('agents', { op, agent })
}
export function resetModel() {
  return local('reset', {})
}

export function localConnection(
  settings: PersonalState,
  profile: AgentProfile,
): Connection | undefined {
  const model = settings.plans?.[profile.id]?.model ?? settings.model?.model
  if (!model) return
  return {
    config: {
      url: location.origin + '/local/' + profile.id,
      token: personalToken(),
      personal: true,
    },
    info: {
      name: profile.name,
      model,
    },
  }
}
