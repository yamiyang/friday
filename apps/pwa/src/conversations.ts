import { signal } from 'motmot'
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
import type { Connection } from './Dialogs'
import { beginTurn, progress, type Turn } from './timeline'

type Thread = {
  session: string
  turns: Turn[]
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
  return { session: crypto.randomUUID(), turns: [], busy: false }
}

// A stream belongs to the conversation that opened it, even while another chat is visible.
// A turn itself runs on the host: losing a stream only stops following it.
export function createConversations(connect: (id: string) => Connection | undefined) {
  const threads = signal<Record<string, Thread>>({})
  const running = new Map<string, AbortController>()
  const put = (id: string, thread: Thread) => threads.update((old) => ({ ...old, [id]: thread }))

  function configFor(id: string): AgentConfig | undefined {
    const link = connect(id)
    return link?.config.personal ? link.config : undefined
  }
  function stopServer(id: string, thread?: Thread) {
    if (!thread?.busy) return
    const config = configFor(id)
    if (!config) return
    void Promise.resolve(stopAgent(config, thread.session)).catch(() => undefined)
  }

  function dispose() {
    for (const control of running.values()) control.abort()
    running.clear()
  }

  function reset(id: string) {
    stopServer(id, threads.value[id])
    running.get(id)?.abort()
    running.delete(id)
    // An explicit new chat must not auto-restore the previous session on re-selection.
    put(id, fresh())
  }

  function forget(id: string, session: string) {
    // A confirmed deletion may finish after the user has switched to a new conversation.
    if (threads.value[id]?.session === session) put(id, fresh())
  }

  async function follow(
    id: string,
    session: string,
    turns: Turn[],
    before: number | undefined,
    active: { message: string; createdAt: number },
    config: AgentConfig,
    control: AbortController,
  ) {
    let turn = beginTurn(active.message, active.createdAt)
    const publish = (busy: boolean) => put(id, { session, turns: [...turns, turn], busy, before })
    publish(true)
    try {
      const attached = await attachAgent(
        config,
        session,
        (event) => {
          if (running.get(id) !== control) return
          turn = progress(turn, event)
          publish(true)
        },
        control.signal,
      )
      if (!attached) {
        const page = await readHistory(id, session, control.signal)
        put(id, { session, turns: page.turns, busy: false, before: page.before })
        return
      }
      if (running.get(id) === control) publish(false)
    } catch (error) {
      if (running.get(id) !== control) return
      const code = control.signal.aborted ? 'STOP' : agentErrorCode(error)
      turn = progress(turn, { type: 'error', code })
      publish(false)
    }
  }

  async function restore(id: string, session: string, prior?: Thread) {
    const control = new AbortController()
    running.set(id, control)
    const base = { session, turns: prior?.turns ?? [], busy: false, before: prior?.before }
    put(id, { ...base, read: 'loading' })
    try {
      let page
      try {
        page = await readHistory(id, session, control.signal, base.before)
      } catch {
        if (!control.signal.aborted) put(id, { ...base, read: 'failed' })
        return
      }
      const turns = [...page.turns, ...base.turns]
      const config = page.active ? configFor(id) : undefined
      if (!config) {
        put(id, { ...base, turns, before: page.before })
        return
      }
      await follow(id, session, turns, page.before, page.active!, config, control)
    } finally {
      if (running.get(id) === control) running.delete(id)
    }
  }

  /** Read the latest saved session the first time a Being is opened. */
  function open(id: string, latest?: string) {
    if (latest && !threads.value[id]) void restore(id, latest)
  }

  async function send(id: string, link: Connection, message: string) {
    if (running.has(id)) return false
    const current = threads.value[id] ?? fresh()
    const control = new AbortController()
    running.set(id, control)
    let turn = beginTurn(message)
    const publish = (busy: boolean) =>
      put(id, { ...current, turns: [...current.turns, turn], busy })
    publish(true)
    function push(e: AgentEvent) {
      if (running.get(id) !== control) return
      turn = progress(turn, e)
      publish(true)
    }
    void runAgent(link.config, current.session, message, push, control.signal)
      .catch((error) =>
        push({ type: 'error', code: control.signal.aborted ? 'STOP' : agentErrorCode(error) }),
      )
      .finally(() => {
        if (running.get(id) === control) {
          running.delete(id)
          publish(false)
        }
      })
    return true
  }
  function stop(id: string) {
    stopServer(id, threads.value[id])
    running.get(id)?.abort()
  }
  function vote(id: string, link: Connection, action: string, allow: boolean) {
    return approve(link.config, threads.value[id]!.session, action, allow)
  }
  function historyFor(id: string, latest?: string): HistoryControls {
    const current = threads.value[id]
    // Only an unsent chat uses the legacy per-Agent draft. Reserve the saved session's
    // own key immediately, even on the first render before the read starts.
    const blank = current && !current.turns.length && !current.read
    return {
      session: blank ? undefined : (current?.session ?? latest),
      read: current?.read,
      before: current?.before,
      load: (session) => void restore(id, session),
      older: () => {
        const thread = threads.value[id]!
        void restore(id, thread.session, thread)
      },
      forget: (session) => forget(id, session),
    }
  }
  return { threads, open, send, reset, historyFor, stop, vote, dispose }
}
