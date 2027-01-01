import type { AgentProfile } from '../agent-store'

/** Generic context handed to a personal API plugin. It carries no model knowledge. */
export type PluginContext = {
  home: string
  env: NodeJS.ProcessEnv
  transport: typeof fetch
  agents: readonly AgentProfile[]
}

/** A paired host endpoint under `/local/v1/plugins/<id>`. The plugin owns its request shape. */
export type PersonalPlugin = {
  id: string
  handle(input: unknown, context: PluginContext): Promise<object> | object
}
