import type { ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import {
  emptyBoard,
  MAX_LOCAL_BOARD_LENGTH,
  parseBoard,
  type Board,
  type Card,
} from '../../packages/schema/src/index'
import {
  activity,
  blank,
  idle,
  publicState,
  sessionState,
  type Activity,
  type Insight,
} from './being'
import type { Codec } from '../codec'
import type { LiveExecution } from '../../packages/schema/src/execution'

/** An empty session marks the public board. */
export const boardSchema = `
CREATE TABLE IF NOT EXISTS boards (
  owner TEXT NOT NULL, agent TEXT NOT NULL, session TEXT NOT NULL, body BLOB NOT NULL,
  PRIMARY KEY(owner,agent,session),
  FOREIGN KEY(owner,agent) REFERENCES agents(owner,id) ON DELETE CASCADE
);
`
type Store = { owner: string; codec: Codec }
/** The public update also lists the cards of the plugin, so the owner can restore one. */
type Update = { agent: string; session?: string; board: Board; supplied?: Card[] }
/** `off` holds the IDs of supplied cards the owner removed. */
type Saved = Board & { off?: string[] }
/** Read a Being. Without `create`, one that does not exist yet has no insight. */
export type Inspect = (
  store: Store,
  agent: string,
  session: string,
  create?: boolean,
) => { identity: { name: string; persona: string }; insight?: Insight }

const same = (a: Card, b: Card) =>
  a.slot === b.slot && a.when === b.when && isDeepStrictEqual(a.ui, b.ui)

/** Boards of the local Beings, and the streams that tell each open page about a change. */
export function createBoards(db: DatabaseSync, inspect: Inspect, supplied: Card[]) {
  const snapshots = new Map<string, LiveExecution>()
  const streams = new Map<ServerResponse, string>()
  const live = new Map<string, Activity>()
  // The details are large, so keep only those of the latest conversation of each Being.
  const details = new Map<string, { session: string; state: object }>()
  const label = (agent: string, session: string) => ['board', agent, session].join(':')
  const keyOf = (...parts: string[]) => parts.join(':')

  function board(store: Store, agent: string, session = ''): Board {
    const row = db
      .prepare('SELECT body FROM boards WHERE owner=? AND agent=? AND session=?')
      .get(store.owner, agent, session)
    const saved: Saved = row
      ? store.codec.open<Saved>(label(agent, session), row.body as Uint8Array)
      : session
        ? emptyBoard()
        : { data: blank, cards: [] }
    if (!session) {
      const { identity, insight } = inspect(store, agent, 'inspection')
      const { off = [] } = saved
      // Cards saved before the plugin had IDs are copies of its own.
      const changed = saved.cards.filter((card) => !supplied.some((item) => same(item, card)))
      const ids = new Set(supplied.map(({ id }) => id))
      const plugin = supplied
        .filter(({ id }) => !off.includes(id!))
        .map((item) => changed.find((card) => card.id === item.id) ?? item)
      const own = changed.filter((card) => !ids.has(card.id))
      const being = publicState(identity, insight)
      return { cards: [...plugin, ...own], data: { ...saved.data, being } }
    }
    const detail = details.get(keyOf(store.owner, agent))
    const key = keyOf(store.owner, agent, session)
    const being = {
      ...(live.get(key) ?? idle),
      ...(snapshots.has(key) && { execution: snapshots.get(key) }),
      ...(detail?.session === session && detail.state),
    }
    return { cards: saved.cards, data: { ...saved.data, being } }
  }
  const update = (store: Store, agent: string, session?: string): Update => ({
    agent,
    ...(session ? { session } : { supplied }),
    board: board(store, agent, session),
  })
  function push(store: Store, agent: string, session?: string) {
    const open = [...streams].filter(([, owner]) => owner === store.owner)
    if (!open.length) return
    const line = JSON.stringify(update(store, agent, session)) + '\n'
    for (const [res] of open) res.write(line)
  }
  function look(store: Store, agent: string, session: string, create?: boolean) {
    const { insight } = inspect(store, agent, session, create)
    if (insight) details.set(keyOf(store.owner, agent), { session, state: sessionState(insight) })
  }

  return {
    /** Send every board once, then each change. The page drops its copy when the stream ends. */
    stream(store: Store, agents: readonly string[], res: ServerResponse) {
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'x-accel-buffering': 'no',
      })
      const sessions = new Map<string, [string, string]>()
      const add = (agent: string, session: string) =>
        sessions.set(keyOf(agent, session), [agent, session])
      for (const { agent, session } of db
        .prepare("SELECT agent,session FROM boards WHERE owner=? AND session<>''")
        .all(store.owner))
        add(String(agent), String(session))
      for (const key of live.keys()) {
        const [owner, agent, session] = key.split(':') as [string, string, string]
        if (owner === store.owner) add(agent, session)
      }
      for (const [key, { session }] of details) {
        const [owner, agent] = key.split(':') as [string, string]
        if (owner === store.owner) add(agent, session)
      }
      for (const agent of agents) res.write(JSON.stringify(update(store, agent)) + '\n')
      for (const [agent, session] of sessions.values())
        res.write(JSON.stringify(update(store, agent, session)) + '\n')
      streams.set(res, store.owner)
      res.once('close', () => streams.delete(res))
    },
    /** Tell open pages about a new Being. */
    announce: (store: Store, agent: string) => push(store, agent),
    /** Read a Being again and return both boards of a conversation. */
    refresh(store: Store, agent: string, session: string): Update[] {
      look(store, agent, session, true)
      return [update(store, agent), update(store, agent, session)]
    },
    save(store: Store, agent: string, session: string | undefined, input: unknown): boolean {
      const parsed = parseBoard(input, MAX_LOCAL_BOARD_LENGTH)
      if (!parsed) return false
      // The plugin writes this part itself.
      const { being, ...data } = parsed.data
      const saved: Saved = { data, cards: parsed.cards }
      if (!session) {
        // Keep supplied cards out of the record, so that an update of the plugin reaches them.
        saved.cards = parsed.cards.filter((card) => !supplied.some((item) => same(item, card)))
        saved.off = supplied
          .filter((item) => !parsed.cards.some((card) => card.id === item.id || same(item, card)))
          .map(({ id }) => id!)
      }
      db.prepare(
        `INSERT INTO boards VALUES(?,?,?,?)
         ON CONFLICT(owner,agent,session) DO UPDATE SET body=excluded.body`,
      ).run(store.owner, agent, session ?? '', store.codec.seal(label(agent, session ?? ''), saved))
      push(store, agent, session)
      return true
    },
    remove(store: Store, agent: string, session: string) {
      db.prepare('DELETE FROM boards WHERE owner=? AND agent=? AND session=?').run(
        store.owner,
        agent,
        session,
      )
      live.delete(keyOf(store.owner, agent, session))
      const key = keyOf(store.owner, agent)
      if (details.get(key)?.session === session) details.delete(key)
    },
    removeAgent(store: Store, agent: string) {
      const removed = db
        .prepare('DELETE FROM boards WHERE owner=? AND agent=?')
        .run(store.owner, agent).changes
      const prefix = store.owner + ':' + agent + ':'
      for (const key of [...live.keys()]) if (key.startsWith(prefix)) live.delete(key)
      for (const key of [...snapshots.keys()]) if (key.startsWith(prefix)) snapshots.delete(key)
      details.delete(store.owner + ':' + agent)
      return Number(removed)
    },
    project(store: Store, agent: string, session: string, value: LiveExecution) {
      snapshots.set(keyOf(store.owner, agent, session), value)
      try {
        push(store, agent, session)
      } catch {
        /* Optional projections never stop a run. */
      }
    },
    /** Follow one turn. The status always ends with it, whatever happens to the turn. */
    async turn<T extends object>(
      store: Store,
      agent: string,
      session: string,
      run: (note: (event: Parameters<typeof activity>[1]) => void) => Promise<T>,
    ): Promise<T> {
      const key = keyOf(store.owner, agent, session)
      const set = (next: Activity) => {
        if (next === live.get(key)) return
        live.set(key, next)
        try {
          push(store, agent, session)
        } catch {
          /* Delivery is independent of the reply. */
        }
      }
      const last = live.get(key) ?? idle
      set(activity({ ...last, status: '', tool: '' }, { type: 'thinking' }))
      let done = last
      try {
        const reply = await run((event) => set(activity(live.get(key)!, event)))
        if ('steps' in reply) done = { ...idle, ...pick(reply) }
        return reply
      } finally {
        snapshots.delete(key)
        set({ ...done, status: '', tool: '' })
        try {
          look(store, agent, session)
          push(store, agent, session)
          push(store, agent)
        } catch {
          // An unreadable state must not replace the answer. The old details stay.
        }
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
