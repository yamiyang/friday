import type { BeingPlugin } from '@kinyo/being/client'
import { join } from 'node:path'
import { createAdapter } from './channel'
import { openAgentStore } from './agent-store'
import { organizationTools } from './organization'
import { subsessionTools } from './subsessions'

export { createAdapter }

/** The desktop and CLI both load this trusted companion through the Being plugin registry. */
export function createPlugins({
  home,
  env,
}: {
  home: string
  env: Record<string, string | undefined>
}): BeingPlugin[] {
  const directory = env.FRIDAY_CHAT_HOME || join(home, '.friday-chat')
  let store: ReturnType<typeof openAgentStore> | undefined
  const close = () => {
    store?.close()
    store = undefined
  }
  return [
    { id: 'chat.messaging', channel: createAdapter() },
    {
      id: 'chat.organization',
      tools(context) {
        if (!context.device) return
        store ??= openAgentStore(directory)
        return organizationTools(store.db)(context)
      },
      close,
    },
    {
      id: 'chat.subsessions',
      tools(context) {
        if (!context.device) return
        store ??= openAgentStore(directory)
        return subsessionTools(store.db)(context)
      },
      close,
    },
  ]
}
