import type { ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { emptyBoard, parseBoard, type Board } from '../packages/schema/src/index'
import { activity, defaultBoard, idle, type Activity } from './being-board'
import type { Codec } from './transcripts'

/** An empty session marks the public board. */
export const boardSchema = `
CREATE TABLE IF NOT EXISTS boards (
  owner TEXT NOT NULL, agent TEXT NOT NULL, session TEXT NOT NULL, body BLOB NOT NULL,
  PRIMARY KEY(owner,agent,session),
  FOREIGN KEY(owner,agent) REFERENCES agents(owner,id) ON DELETE CASCADE
);
`
type Store = { owner: string; codec: Codec }
type Update = { agent: string; session?: string; board: Board }

/** Boards of the local Beings, and the streams that tell each open page about a change. */
export function createBoards(db: DatabaseSync, stateOf: (store: Store, agent: string) => object) {
  const streams = new Map<ServerResponse, string>()
  const live = new Map<string, Activity>()
  const label = (agent: string, session: string) => ['board', agent, session].join(':')
  const liveKey = (owner: string, agent: string, session: string) =>
    [owner, agent, session].join(':')

  function board(store: Store, agent: string, session = ''): Board {
    const row = db
      .prepare('SELECT body FROM boards WHERE owner=? AND agent=? AND session=?')
      .get(store.owner, agent, session)
    const saved = row
      ? store.codec.open<Board>(label(agent, session), row.body as Uint8Array)
      : session
        ? emptyBoard()
        : defaultBoard
    const being = session
      ? (live.get(liveKey(store.owner, agent, session)) ?? idle)
      : stateOf(store, agent)
    return { cards: saved.cards, data: { ...saved.data, being } }
  }
  const update = (store: Store, agent: string, session?: string): Update => ({
    agent,
    ...(session && { session }),
    board: board(store, agent, session),
  })
  function push(store: Store, agent: string, session?: string) {
    const open = [...streams].filter(([, owner]) => owner === store.owner)
    if (!open.length) return
    const line = JSON.stringify(update(store, agent, session)) + '\n'
    for (const [res] of open) res.write(line)
  }

  return {
    /** Send every board once, then each change. The page drops its copy when the stream ends. */
    stream(store: Store, agents: readonly string[], res: ServerResponse) {
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'x-accel-buffering': 'no',
      })
      const sessions = new Map<string, [string, string]>()
      for (const { agent, session } of db
        .prepare("SELECT agent,session FROM boards WHERE owner=? AND session<>''")
        .all(store.owner))
        sessions.set(agent + ':' + session, [String(agent), String(session)])
      for (const key of live.keys()) {
        const [owner, agent, session] = key.split(':') as [string, string, string]
        if (owner === store.owner) sessions.set(agent + ':' + session, [agent, session])
      }
      for (const agent of agents) res.write(JSON.stringify(update(store, agent)) + '\n')
      for (const [agent, session] of sessions.values())
        res.write(JSON.stringify(update(store, agent, session)) + '\n')
      streams.set(res, store.owner)
      res.once('close', () => streams.delete(res))
    },
    /** Tell open pages about a new Being. */
    announce: (store: Store, agent: string) => push(store, agent),
    save(store: Store, agent: string, session: string | undefined, input: unknown): boolean {
      const parsed = parseBoard(input)
      if (!parsed) return false
      // Chat writes this part itself.
      const { being, ...data } = parsed.data
      const body = store.codec.seal(label(agent, session ?? ''), { ...parsed, data })
      db.prepare(
        `INSERT INTO boards VALUES(?,?,?,?)
         ON CONFLICT(owner,agent,session) DO UPDATE SET body=excluded.body`,
      ).run(store.owner, agent, session ?? '', body)
      push(store, agent, session)
      return true
    },
    remove(store: Store, agent: string, session: string) {
      db.prepare('DELETE FROM boards WHERE owner=? AND agent=? AND session=?').run(
        store.owner,
        agent,
        session,
      )
      live.delete(liveKey(store.owner, agent, session))
    },
    /** Follow one turn. The status always ends with it, whatever happens to the turn. */
    async turn<T extends object>(
      store: Store,
      agent: string,
      session: string,
      run: (note: (event: Parameters<typeof activity>[1]) => void) => Promise<T>,
    ): Promise<T> {
      const key = liveKey(store.owner, agent, session)
      const set = (next: Activity) => {
        if (next === live.get(key)) return
        live.set(key, next)
        push(store, agent, session)
      }
      const last = live.get(key) ?? idle
      set(activity({ ...last, status: '', tool: '' }, { type: 'thinking' }))
      let done = last
      try {
        const reply = await run((event) => set(activity(live.get(key)!, event)))
        if ('steps' in reply) done = { ...idle, ...pick(reply) }
        return reply
      } finally {
        set({ ...done, status: '', tool: '' })
        push(store, agent)
      }
    },
    /** End the streams of every other owner, or of all. */
    close(keep?: string) {
      for (const [res, owner] of streams) if (owner !== keep) res.destroy()
    },
  }
}
const pick = (reply: object) => {
  const { steps, used } = reply as { steps: number; used: number }
  return { steps, tokens: used }
}
