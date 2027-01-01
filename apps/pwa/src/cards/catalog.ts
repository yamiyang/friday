import { messageRegistry } from './host/message'
import live from './plugins/execution-live'
import history from './plugins/execution-history'
export { ComposerStatus as composerCard } from './plugins/composer-status'

export const messagePlugins = [live, history]
export const messageCards = messageRegistry(messagePlugins)
