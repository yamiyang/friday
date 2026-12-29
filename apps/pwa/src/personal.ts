import { z } from 'zod'
import type { Connection } from './Dialogs'

const friend = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(40),
  gender: z.string().max(20),
  persona: z.string().max(2000),
})
const provider = z.object({ baseURL: z.string(), model: z.string() })
const state = z.object({
  model: provider.nullable(),
  friends: z.array(friend).max(20),
  agent: z.enum(['linked', 'available']).optional(),
})
export type PersonalState = z.infer<typeof state>
export type Friend = z.infer<typeof friend>

function token(): string {
  const key = 'friday.personal.v1'
  const saved = localStorage.getItem(key)
  if (saved) return saved
  const value = crypto.randomUUID()
  localStorage.setItem(key, value)
  return value
}

// No configuration or credentials in URLs, caches, or invitations.
async function local(action: string, body: object, ticket?: string): Promise<PersonalState> {
  const response = await fetch('/local/v1/' + action, {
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
    signal: AbortSignal.timeout(12000),
  })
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
export function saveFriends(friends: Friend[]) {
  return local('friends', { friends })
}
export function resetModel() {
  return local('reset', {})
}

export function localConnection(settings: PersonalState, profile?: Friend): Connection | undefined {
  if (!settings.model) return
  return {
    config: {
      url: location.origin + '/local/' + (profile?.id ?? 'default'),
      token: token(),
      personal: true,
    },
    info: { name: profile?.name ?? 'Friday Agent', model: settings.model.model, tools: [] },
  }
}
