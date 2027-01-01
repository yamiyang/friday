import { modelPlugin } from './model'
import type { PersonalPlugin } from './types'

export type { PersonalPlugin, PluginContext } from './types'

/** Personal API plugins. Chat core forwards paired requests and knows nothing about their payloads. */
export const personalPlugins: Readonly<Record<string, PersonalPlugin>> = Object.fromEntries(
  [modelPlugin].map((plugin) => [plugin.id, plugin]),
)
