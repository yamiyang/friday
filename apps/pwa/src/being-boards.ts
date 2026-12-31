import { emptyBoard, parseBoard, type Board } from '@friday/schema'
import { signal } from 'motmot'
import { postPersonal, readPersonal } from './personal'

type Boards = Record<string, Board>
const RETRY = 2000

/** Boards of the local Beings, kept up to date by one stream from the personal host. */
export function createBeingBoards() {
  const boards = signal<Boards>({})
  const control = new AbortController()
  const { signal: stopped } = control
  let timer: ReturnType<typeof setTimeout>

  function accept(line: string) {
    const { agent, session = '', board } = JSON.parse(line)
    const parsed = parseBoard(board)
    if (parsed) boards.update((old) => ({ ...old, [agent + ':' + session]: parsed }))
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
        lines.forEach(accept)
      }
    } catch {
      // The host stopped or is not ready yet.
    }
    if (stopped.aborted) return
    // A lost stream cannot end a status, so show nothing rather than an old one.
    boards.value = {}
    timer = setTimeout(follow, RETRY)
  }

  return {
    start: () => void follow(),
    stop() {
      control.abort()
      clearTimeout(timer)
    },
    get: (agent: string, session = '') => boards.value[agent + ':' + session] ?? emptyBoard(),
    async save(agent: string, board: Board, session?: string) {
      const timeout = AbortSignal.timeout(12000)
      const response = await postPersonal('boards', { agent, session, board }, timeout)
      if (!response.ok) throw new Error('Could not save the board')
    },
  }
}
