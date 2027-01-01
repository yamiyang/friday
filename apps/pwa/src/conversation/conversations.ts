import { signal } from '@kinyo/ui'
import type { ChatMessage, Part, TurnIds } from '@friday/schema'
import { readHistory } from './history'
import {
  agentErrorCode,
  approve,
  attachAgent,
  runAgent,
  stopAgent,
  type AgentConfig,
  type AgentEvent,
} from './agent'
import type { Connection } from '../Dialogs'
import { beginTurn, progress, type Approval } from './timeline'

type Thread = {
  session: string
  messages: ChatMessage[]
  approval?: Approval
  busy: boolean
  before?: number
  read?: 'loading' | 'failed'
}
export type HistoryControls = {
  session?: string
  read?: Thread['read']
  before?: number
  load(session: string): void
  forget(session: string): void
  older(): void
}
function fresh(): Thread {
  return { session: crypto.randomUUID(), messages: [], busy: false }
}
export function createConversations(connect: (id: string) => Connection | undefined) {
  const threads = signal<Record<string, Thread>>({})
  const running = new Map<string, AbortController>()
  const put = (id: string, thread: Thread) => threads.update((old) => ({ ...old, [id]: thread }))
  function configFor(id: string) {
    const link = connect(id)
    return link?.config.personal ? link.config : undefined
  }
  function stop(id: string) {
    const thread = threads.value[id]
    const config = thread?.busy && configFor(id)
    if (config) void stopAgent(config, thread.session).catch(() => undefined)
    running.get(id)?.abort()
  }
  function dispose() {
    for (const control of running.values()) control.abort()
    running.clear()
  }
  function reset(id: string) {
    stop(id)
    running.delete(id)
    put(id, fresh())
  }
  function forget(id: string, session: string) {
    if (threads.value[id]?.session === session) put(id, fresh())
  }
  async function stream(
    id: string,
    base: Thread,
    config: AgentConfig,
    control: AbortController,
    message: string,
    active?: TurnIds,
    parts?: Part[],
  ) {
    const { session } = base
    let exchange = beginTurn(session, id, message, active, parts)
    function publish(busy: boolean) {
      const { user, answer, approval } = exchange
      put(id, { ...base, messages: [...base.messages, user, answer], approval, busy })
    }
    function push(event: AgentEvent) {
      if (running.get(id) !== control) return
      exchange = progress(exchange, event)
      publish(true)
    }
    publish(true)
    try {
      if (active) {
        if (!(await attachAgent(config, session, push, control.signal))) {
          const page = await readHistory(id, session, control.signal)
          put(id, { session, messages: page.messages, busy: false, before: page.before })
          return
        }
      } else await runAgent(config, session, message, push, control.signal, parts)
    } catch (error) {
      push({
        type: 'error',
        code: control.signal.aborted ? 'STOP' : agentErrorCode(error),
        ...(!config.personal && control.signal.aborted && !exchange.acted && { retry: true }),
      })
    }
    if (running.get(id) === control) publish(false)
  }
  async function restore(id: string, session: string, prior?: Thread) {
    const control = new AbortController()
    const previous = running.get(id)
    if (previous && previous !== control) previous.abort()
    running.set(id, control)
    const base = { session, messages: prior?.messages ?? [], busy: false, before: prior?.before }
    put(id, { ...base, read: 'loading' })
    try {
      const page = await readHistory(id, session, control.signal, base.before)
      const messages = [...page.messages, ...base.messages]
      const link = page.active ? connect(id) : undefined
      const config = link?.config.personal && link.info.model ? link.config : undefined
      if (!config) {
        put(id, {
          ...base,
          messages: page.active ? messages.slice(0, -2) : messages,
          before: page.before,
        })
        return
      }
      await stream(
        id,
        { ...base, messages: messages.slice(0, -2), before: page.before },
        config,
        control,
        messages.at(-2)!.content,
        page.active,
        messages.at(-2)!.parts,
      )
    } catch {
      if (!control.signal.aborted) put(id, { ...base, read: 'failed' })
    } finally {
      if (running.get(id) === control) running.delete(id)
    }
  }
  function open(id: string, latest?: string) {
    if (latest && !threads.value[id]) void restore(id, latest)
  }
  function openSession(id: string, session: string) {
    const current = threads.value[id]
    if (current?.session === session && (current.messages.length || current.read)) return
    void restore(id, session)
  }
  async function send(id: string, link: Connection, message: string, parts?: Part[]) {
    if (running.has(id)) return false
    const control = new AbortController()
    running.set(id, control)
    void stream(id, threads.value[id] ?? fresh(), link.config, control, message, undefined, parts).finally(() => {
      if (running.get(id) === control) running.delete(id)
    })
    return true
  }
  function vote(id: string, link: Connection, action: string, allow: boolean) {
    return approve(link.config, threads.value[id]!.session, action, allow)
  }
  function historyFor(id: string, latest?: string, selected?: string): HistoryControls {
    const current = threads.value[id]
    const thread = selected && current?.session !== selected ? undefined : current
    const blank = thread && !thread.messages.length && !thread.read
    return {
      session: selected ?? (blank ? undefined : (thread?.session ?? latest)),
      read: thread?.read,
      before: thread?.before,
      load: (session) => void restore(id, session),
      older: () => {
        const current = threads.value[id]!
        void restore(id, current.session, current)
      },
      forget: (session) => forget(id, session),
    }
  }
  return { threads, open, openSession, send, reset, historyFor, stop, vote, dispose }
}
