import {
  emptyBoard,
  MAX_LOCAL_BOARD_LENGTH,
  parseBoard,
  type Board,
  type Card,
} from '@friday/schema'
import { signal } from '@kinyo/ui'
import { postPersonal, readPersonal } from '../../personal'

type Boards = Record<string, Board>
type Update = { agent: string; session?: string; board: unknown; supplied?: Card[] }
type SyncMessage =
  | { type: 'hello' }
  | { type: 'update'; update: Update }
  | { type: 'snapshot'; boards: Boards; supplied: Record<string, Card[]> }
const RETRY = 2000
const LOCK = 'friday-chat-boards-stream'
const CHANNEL = 'friday-chat-boards-v1'

/** Boards of the local Beings, kept up to date by one stream shared across tabs. */
export function createBeingBoards() {
  const boards = signal<Boards>({})
  /** Cards that come with each Being. */
  const supplied = signal<Record<string, Card[]>>({})
  const control = new AbortController()
  const { signal: stopped } = control
  let timer: ReturnType<typeof setTimeout>
  let channel: BroadcastChannel | undefined
  let leader = false

  function apply({ agent, session = '', board, supplied: cards }: Update) {
    // The host adds its own data to what the owner may save.
    const parsed = parseBoard(board, MAX_LOCAL_BOARD_LENGTH * 2)
    if (parsed) boards.update((old) => ({ ...old, [agent + ':' + session]: parsed }))
    if (cards) supplied.update((old) => ({ ...old, [agent]: cards }))
  }
  function accept(update: Update) {
    apply(update)
    channel?.postMessage({ type: 'update', update } satisfies SyncMessage)
  }
  function snapshot() {
    channel?.postMessage({
      type: 'snapshot',
      boards: boards.value,
      supplied: supplied.value,
    } satisfies SyncMessage)
  }
  function share() {
    channel = new BroadcastChannel(CHANNEL)
    channel.onmessage = ({ data }: MessageEvent<SyncMessage>) => {
      if (data.type === 'hello') {
        if (leader) snapshot()
      } else if (data.type === 'snapshot') {
        if (!leader) {
          boards.value = data.boards
          supplied.value = data.supplied
        }
      } else apply(data.update)
    }
    channel.postMessage({ type: 'hello' } satisfies SyncMessage)
  }
  async function post(body: object) {
    const response = await postPersonal('boards', body, AbortSignal.timeout(12000))
    if (!response.ok) throw new Error('Boards unavailable')
    return response.json()
  }
  async function follow() {
    try {
      const response = await readPersonal('boards', stopped)
      let rest = ''
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const lines = (rest + value).split('\n')
        rest = lines.pop()!
        for (const line of lines) accept(JSON.parse(line))
      }
    } catch {
      // The host stopped or is not ready yet.
    }
    if (stopped.aborted) return
    // A lost stream cannot end a status, so show nothing rather than an old one.
    boards.value = {}
    snapshot()
    timer = setTimeout(follow, RETRY)
  }

  return {
    start() {
      if (typeof navigator.locks === 'undefined') {
        void follow()
        return
      }
      share()
      void navigator.locks
        .request(LOCK, { signal: stopped }, async () => {
          leader = true
          void follow()
          await new Promise<void>((resolve) =>
            stopped.addEventListener('abort', () => resolve(), { once: true }),
          )
          leader = false
        })
        .catch(() => undefined)
    },
    stop() {
      control.abort()
      clearTimeout(timer)
      channel?.close()
      channel = undefined
    },
    get: (agent: string, session = '') => boards.value[agent + ':' + session] ?? emptyBoard(),
    supplied: (agent: string) => supplied.value[agent] ?? [],
    save: (agent: string, board: Board, session?: string) => post({ agent, session, board }),
    /** Read the Being again. Its boards arrive with the answer. */
    async refresh(agent: string, session: string) {
      const answer = (await post({ agent, session })) as { boards: Update[] }
      answer.boards.forEach(accept)
    },
  }
}
