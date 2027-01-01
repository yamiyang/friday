import type { ChatMessage, Data } from '@friday/schema'
import type { Node } from '@kinyo/ui'

export type MessageContext = Pick<
  ChatMessage,
  'sessionId' | 'turnId' | 'senderId' | 'status' | 'createdAt'
> & {
  agent: string
  messageId: string
  data: Data
  show: (node?: Node) => void
}
export type MessagePosition = 'before' | 'header' | 'after'

export type MessagePlugin = {
  id: string
  name: string
  slot: `message.${MessagePosition | 'active'}`
  render: (context: MessageContext) => Node | null
}

export function messageRegistry(plugins: readonly MessagePlugin[]) {
  const ids = new Set<string>()
  for (const plugin of plugins) {
    if (ids.has(plugin.id)) throw Error('Duplicate message card')
    ids.add(plugin.id)
  }
  return (context: MessageContext, position: MessagePosition, disabled?: unknown) => {
    const active = context.status === 'running' || context.status === 'waiting'
    return plugins.flatMap((plugin) => {
      if (Array.isArray(disabled) && disabled.includes(plugin.id)) return []
      if (
        plugin.slot !== 'message.' + position &&
        !(position === 'before' && active && plugin.slot === 'message.active')
      )
        return []
      try {
        const node = plugin.render(context)
        return node ? [node] : []
      } catch {
        return []
      }
    })
  }
}
