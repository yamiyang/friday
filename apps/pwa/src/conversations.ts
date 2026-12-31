import { signal } from 'motmot'
import { readHistory } from './history'
import { agentErrorCode, approve, runAgent, type AgentEvent } from './agent'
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
export function createConversations() {
  const threads = signal<Record<string, Thread>>({})
  const running = new Map<string, AbortController>()
  const put = (id: string, thread: Thread) =>
    threads.update((old) => ({ ...old, [id]: thread }))

  function dispose() {
    for (const control of running.values()) control.abort()
    running.clear()
  }

  function reset(id: string) {
    running.get(id)?.abort()
    running.delete(id)
    // An explicit new chat must not auto-restore the previous session on re-selection.
    put(id, fresh())
  }

  function forget(id: string, session: string) {
    // A confirmed deletion may finish after the user has switched to a new conversation.
    if (threads.value[id]?.session === session) put(id, fresh())
  }

  async function restore(id: string, session: string, prior?: Thread) {
    const control = new AbortController()
    running.set(id, control)
    const base = { session, turns: prior?.turns ?? [], busy: false, before: prior?.before }
    put(id, { ...base, read: 'loading' })
    try {
      const page = await readHistory(id, session, control.signal, base.before)
      put(id, { ...base, turns: [...page.turns, ...base.turns], before: page.before })
    } catch {
      if (!control.signal.aborted) put(id, { ...base, read: 'failed' })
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
