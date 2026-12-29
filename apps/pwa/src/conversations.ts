import { useEffect, useRef, useState } from 'react'
import { agentErrorCode, approve, runAgent, type AgentEvent } from './agent'
import type { Connection } from './Dialogs'
import { beginTurn, progress, type Turn } from './timeline'

type Thread = { session: string; turns: Turn[]; busy: boolean }

// A stream belongs to the conversation that opened it, even while another chat is visible.
export function useConversations() {
  const [threads, setThreads] = useState<Record<string, Thread>>({})
  const running = useRef(new Map<string, AbortController>())

  useEffect(
    () => () => {
      for (const control of running.current.values()) control.abort()
      running.current.clear()
    },
    [],
  )

  function reset(id?: string) {
    if (!id) {
      for (const control of running.current.values()) control.abort()
      running.current.clear()
      setThreads({})
      return
    }
    running.current.get(id)?.abort()
    running.current.delete(id)
    setThreads((old) => {
      const copy = { ...old }
      delete copy[id]
      return copy
    })
  }

  async function send(id: string, link: Connection, message: string) {
    if (running.current.has(id)) return false
    const current = threads[id] ?? { session: crypto.randomUUID(), turns: [] }
    const control = new AbortController()
    running.current.set(id, control)
    const userTurns = current.turns
    let turn = beginTurn(message)
    function publish(busy: boolean) {
      const next = { session: current.session, turns: [...userTurns, turn], busy }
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
  return { threads, send, reset, stop, vote }
}
