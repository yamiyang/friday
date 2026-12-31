import { createIdentity } from '@friday/core'
import type { Board } from '@friday/schema'
import { Column, mot, signal, type Child, type Node } from 'motmot'
import { vi } from 'vitest'
import { Dialogs, Main } from '../../src/App'
import type { Direct, DirectState } from '../../src/direct'
import { LocalDraft } from '../../src/lib/drafts'
import type { Memory } from '../../src/lib/memory'
import { createShell, type Shell } from '../../src/model'
import { AgentPart } from '../../src/Thread'
import { click, close, mount } from './canvas'

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

export const identity = createIdentity().identity
export function fakeDirect() {
  return {
    name: 'Bob',
    identity,
    start: vi.fn<(emit: (state: DirectState) => void) => Promise<void>>(async () => {}),
    stop: vi.fn(),
    draft: (id: string) => new LocalDraft(localStorage, identity, id),
    invite: () => 'http://localhost/#/add?u=npubTEST',
    backup: () => 'private key',
    setName: vi.fn(async (_name: string) => {}),
    add: vi.fn(async (_id: string, _name?: string) => 'a'.repeat(64)),
    show: vi.fn(async (_board: Board, _peer?: string) => {}),
    read: vi.fn(async (_id: string) => {}),
    send: vi.fn(async (_id: string, _text: string, _reply?: string) => {}),
    decide: vi.fn(async (_id: string, _message: string, _allow: boolean) => {}),
  }
}
export type FakeDirect = ReturnType<typeof fakeDirect>

let shell: Shell | undefined
export function app(direct: FakeDirect, reload = vi.fn()) {
  shell = createShell(direct as unknown as Direct, reload)
  mount(<Main shell={shell} />, <Dialogs shell={shell} />)
  return shell
}
export function leave() {
  close()
  shell?.dispose()
  shell = undefined
}
export function publish(direct: FakeDirect, peers: DirectState['peers'], connected = true) {
  direct.start.mock.calls[0]![0]({ peers, connected })
}

/** Serve the board stream apart from the replies a test queues. Lines arrive when it sends them. */
export function stubFetch(http: typeof fetch) {
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined
  const opened = vi.fn()
  vi.stubGlobal('fetch', (async (input, init) => {
    if (input !== '/local/v1/boards' || init?.body) return http(input, init)
    opened()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller
      },
    })
    init!.signal!.addEventListener('abort', () => {
      try {
        stream!.error(new Error('aborted'))
      } catch {
        // Already closed by the test.
      }
    })
    return new Response(body)
  }) satisfies typeof fetch)
  return {
    opened,
    push: (text: string) => stream!.enqueue(new TextEncoder().encode(text)),
    end: () => stream!.close(),
  }
}

/** The local server marks its page with this tag. */
export function personalMode() {
  document.head.insertAdjacentHTML('beforeend', '<meta name="friday-mode" content="personal">')
}
export const leavePersonalMode = () => document.querySelector('meta[name=friday-mode]')?.remove()

/** Sidebar rows are named after the conversation, then its badge and preview. */
export const row = (name: string) => new RegExp(`^${name}，`)
export const openRow = (name: string) => click(row(name))

/** Render from a signal so a test can change props in place. */
export function live<T>(initial: T, view: (props: T) => Child) {
  const props = signal(initial)
  const Host = mot(() => () => view(props.value) as Node)
  mount(<Host />)
  return {
    set(next: Partial<T>) {
      props.value = { ...props.value, ...next }
    },
  }
}

const memories = new WeakMap<object, Memory[]>()
/** Every part of a turn, without the list that mounts them on demand. */
export function AgentTurn(props: Omit<Parameters<typeof AgentPart>[0], 'index' | 'memory'>) {
  const rows = memories.get(props.vote) ?? []
  memories.set(props.vote, rows)
  return (
    <Column gap={8}>
      {Array.from({ length: Math.max(1, props.turn.parts.length) }, (_, i) => (
        <AgentPart {...props} index={i} memory={(rows[i] ??= new Map())} />
      ))}
    </Column>
  )
}
