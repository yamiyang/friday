import type { SettingsPlugin } from '../plugin'
import { modelPlugin } from './model'

/** Pluggable settings components. Chat core renders the slots without knowing their payloads. */
export const settingsPlugins: readonly SettingsPlugin[] = [modelPlugin]
