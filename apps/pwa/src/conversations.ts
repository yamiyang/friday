import { useCallback, useEffect, useRef, useState } from 'react'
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
export function useConversations(selected?: string, latest?: string) {
  const [threads, setThreads] = useState<Record<string, Thread>>({})
  const running = useRef(new Map<string, AbortController>())

  useEffect(
    () => () => {
      for (const control of running.current.values()) control.abort()
      running.current.clear()
    },
    [],
  )

  function reset(id: string) {
    running.current.get(id)?.abort()
    running.current.delete(id)
    // An explicit new chat must not auto-restore the previous session on re-selection.
    const next = fresh()
    setThreads((old) => ({ ...old, [id]: next }))
  }

  function forget(id: string, session: string) {
    // A confirmed deletion may finish after the user has switched to a new conversation.
    const next = fresh()
    setThreads((old) => (old[id]?.session === session ? { ...old, [id]: next } : old))
  }

  const restore = useCallback(async (id: string, session: string, prior?: Thread) => {
    const control = new AbortController()
    running.current.set(id, control)
    const base = { session, turns: prior?.turns ?? [], busy: false, before: prior?.before }
    function publish(thread: Thread) {
      setThreads((old) => ({ ...old, [id]: thread }))
    }
    publish({ ...base, read: 'loading' })
    try {
      const page = await readHistory(id, session, control.signal, base.before)
      publish({ ...base, turns: [...page.turns, ...base.turns], before: page.before })
    } catch {
      if (!control.signal.aborted) publish({ ...base, read: 'failed' })
    } finally {
      if (running.current.get(id) === control) running.current.delete(id)
    }
  }, [])

  useEffect(() => {
    if (selected && latest && !threads[selected]) void restore(selected, latest)
  }, [selected, latest, threads, restore])

  async function send(id: string, link: Connection, message: string) {
    if (running.current.has(id)) return false
    const current = threads[id] ?? fresh()
    const control = new AbortController()
    running.current.set(id, control)
    const userTurns = current.turns
    let turn = beginTurn(message)
    function publish(busy: boolean) {
      const next = { ...current, turns: [...userTurns, turn], busy }
      setThreads((old) => ({ ...old, [id]: next }))
    }
    publish(true)
    function push(e: AgentEvent) {
      if (running.current.get(id) !== control) return
      turn = progress(turn, e)
      publish(true)
    }
    void runAgent(link.config, current.session, message, push, control.signal)
      .catch((error) =>
        push({ type: 'error', code: control.signal.aborted ? 'STOP' : agentErrorCode(error) }),
      )
      .finally(() => {
        if (running.current.get(id) === control) {
          running.current.delete(id)
          publish(false)
        }
      })
    return true
  }
  function stop(id: string) {
    running.current.get(id)!.abort()
  }
  function vote(id: string, link: Connection, action: string, allow: boolean) {
    return approve(link.config, threads[id]!.session, action, allow)
  }
  function historyFor(id: string): HistoryControls {
    const current = threads[id]
    // Only an unsent chat uses the legacy per-Agent draft. Reserve the saved session's
    // own key immediately, even on the first render before the read effect starts.
    const blank = current && !current.turns.length && !current.read
    return {
      session: blank ? undefined : (current?.session ?? latest),
      read: !current && latest ? 'loading' : current?.read,
      before: current?.before,
      load: (session) => void restore(id, session),
      older: () => void restore(id, current!.session, current),
      forget: (session) => forget(id, session),
    }
  }
  const archive = selected ? historyFor(selected) : undefined
  return { threads, send, reset, archive, stop, vote }
}
