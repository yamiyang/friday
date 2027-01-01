import {
  clearModelProfile,
  openLocalPlans,
  readModelProfile,
  saveModelProfile,
} from '@kinyo/being/client'
import type { AgentProfile } from '../agent-store'
import type { PersonalPlugin, PluginContext } from './types'

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('BAD_REQUEST')
}
function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value))
  check(Object.keys(value).every((key) => keys.includes(key)))
}
function text(value: unknown, limit: number): string {
  check(typeof value === 'string' && !value.includes('\0') && value.length <= limit)
  return value
}
function agent(context: PluginContext, value: unknown): AgentProfile {
  const id = text(value, 36).toLowerCase()
  const found = context.agents.find((item) => item.id === id)
  check(found)
  return found!
}
function publicProfile(home: string) {
  const saved = readModelProfile(home)
  return saved ? { baseURL: saved.baseURL, model: saved.model } : null
}

/** Model settings plugin: subscription accounts, per-Being selection and the default destination. */
export const modelPlugin: PersonalPlugin = {
  id: 'model',
  async handle(input, context) {
    check(input && typeof input === 'object' && !Array.isArray(input))
    const body = input as Record<string, unknown>
    const accounts = openLocalPlans(context.home, Date.now, context.transport)
    try {
      if (body.op === 'overview') {
        fields(body, ['op'])
        return {
          providers: accounts.providers(),
          accounts: accounts.list(),
          profile: publicProfile(context.home),
        }
      }
      if (body.op === 'agent') {
        fields(body, ['op', 'agent'])
        const selected = agent(context, body.agent)
        return {
          providers: accounts.providers(),
          accounts: accounts.list(),
          selection: accounts.selected(selected.name) ?? null,
        }
      }
      if (body.op === 'login') {
        fields(body, ['op', 'provider', 'account'])
        const { url } = await accounts.signIn(
          text(body.provider, 64),
          body.account === undefined ? undefined : text(body.account, 128),
        )
        return { url }
      }
      if (body.op === 'models') {
        fields(body, ['op', 'provider', 'account'])
        return { models: await accounts.models(text(body.provider, 64), text(body.account, 128)) }
      }
      if (body.op === 'disconnect') {
        fields(body, ['op', 'provider', 'account'])
        accounts.disconnect(text(body.provider, 64), text(body.account, 128))
        return { ok: true }
      }
      if (body.op === 'clear') {
        fields(body, ['op', 'agent'])
        const selected = agent(context, body.agent)
        accounts.select(selected.name, '', null, '')
        return { ok: true }
      }
      if (body.op === 'select') {
        fields(body, ['op', 'agent', 'provider', 'account', 'model'])
        const selected = agent(context, body.agent)
        accounts.select(
          selected.name,
          text(body.provider, 64),
          text(body.account, 128),
          text(body.model, 128),
        )
        return { ok: true }
      }
      if (body.op === 'save-profile') {
        fields(body, ['op', 'baseURL', 'model', 'apiKey'])
        saveModelProfile(context.home, {
          baseURL: text(body.baseURL, 2048),
          model: text(body.model, 256),
          ...(body.apiKey === undefined ? {} : { apiKey: text(body.apiKey, 8192) }),
        })
        return { profile: publicProfile(context.home) }
      }
      if (body.op === 'clear-profile') {
        fields(body, ['op'])
        clearModelProfile(context.home)
        return { ok: true }
      }
      check(false)
    } finally {
      accounts.close()
    }
  },
}
