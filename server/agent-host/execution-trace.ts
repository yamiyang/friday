import { DatabaseSync } from 'node:sqlite'
import { chmodSync, closeSync, constants, lstatSync, openSync } from 'node:fs'
import type { Reply } from '@kinyo/being/client'
import type { TraceItem, TracePage } from '../../packages/schema/src/execution'
import type { StreamEvent } from '../../apps/bridge/src/recording'
import type { Codec } from '../codec'

type Scope = { owner: string; agent: string; session: string; turnId: string; codec: Codec }
const key = ({ owner, agent, session, turnId }: Scope) => [owner, agent, session, turnId]
const label = (scope: Scope, seq: number) => JSON.stringify(['execution', ...key(scope), seq])
const pageSize = 24
const maxLength = 32000

// Only open the host's own file, never the runtime's private context database.
export function executionTrace(path: string) {
  let db: DatabaseSync | undefined
  function database() {
    if (db) return db
    for (const suffix of ['', '-shm', '-wal', '-journal']) {
      const file = lstatSync(path + suffix, { throwIfNoEntry: false })
      if (file && (!file.isFile() || file.nlink !== 1)) throw Error('Invalid execution store')
    }
    closeSync(openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600))
    chmodSync(path, 0o600)
    const handle = new DatabaseSync(path)
    try {
      handle.exec(`PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS execution_log(owner TEXT,agent TEXT,session TEXT,turn TEXT,seq INTEGER,body BLOB NOT NULL,PRIMARY KEY(owner,agent,session,turn,seq)) WITHOUT ROWID;`)
      return (db = handle)
    } catch (error) {
      handle.close()
      throw error
    }
  }
  function start(scope: Scope, redact: (text: string) => string) {
    let seq = 0,
      run = 0,
      incomplete = false
    let pending = '',
      kind = ''
    function record(title: string, detail = '', failed = false) {
      try {
        const clean = redact(detail)
        if (clean.length > maxLength) incomplete = true
        const row: TraceItem = {
          seq: ++seq,
          run,
          at: Math.floor(Date.now() / 1000),
          title: redact(title),
          ...(clean && { detail: clean.slice(0, maxLength) }),
          ...(failed && { failed: true }),
        }
        const body = scope.codec.seal(label(scope, seq), { ...row, incomplete })
        database()
          .prepare('INSERT INTO execution_log VALUES(?,?,?,?,?,?)')
          .run(...key(scope), seq, body)
      } catch {
        incomplete = true
      }
    }
    function flush() {
      if (pending) record(kind, pending)
      pending = ''
    }
    function event(e: StreamEvent) {
      if (e.type === 'reasoning' || e.type === 'system') {
        const next = e.type === 'system' ? '运行提示' : '思考过程'
        if (kind !== next) flush()
        kind = next
        if (pending.length + e.text.length > maxLength) incomplete = true
        pending = (pending + e.text).slice(0, maxLength)
        return
      }
      flush()
      if (e.type === 'thinking') record('模型调用')
      if (e.type === 'tool' || e.type === 'approval')
        record(
          `${e.type === 'approval' ? '请求授权' : '调用工具'} · ${e.title ?? e.name}`,
          JSON.stringify({ id: e.id, args: e.args, note: e.note }, null, 2),
        )
      if (e.type === 'result') record(`工具结果 · ${e.name}`, `${e.id}\n${e.result}`, e.failed)
    }
    return {
      event,
      run() {
        flush()
        run++
        record('开始执行')
      },
      finish(reply: Reply) {
        flush()
        if (reply.type === 'done') record('执行完成', `${reply.steps} 步 · ${reply.used} tokens`)
        else record('执行中断', reply.text, true)
      },
    }
  }
  return {
    start,
    read(scope: Scope, after: number): TracePage | undefined {
      const rows = database()
        .prepare(
          'SELECT seq,body FROM execution_log WHERE owner=? AND agent=? AND session=? AND turn=? AND seq>? ORDER BY seq LIMIT ?',
        )
        .all(...key(scope), after, pageSize + 1)
      if (!rows.length) return
      let incomplete = false
      const items = rows.slice(0, pageSize).map((row) => {
        const { incomplete: gap, ...item } = scope.codec.open<TraceItem & { incomplete: boolean }>(
          label(scope, Number(row.seq)),
          row.body as Uint8Array,
        )
        incomplete ||= gap
        return item
      })
      return {
        items,
        ...(rows.length > pageSize && { next: items.at(-1)!.seq }),
        incomplete: incomplete ? true : undefined,
      }
    },
    remove(owner: string, agent: string, session: string) {
      database()
        .prepare('DELETE FROM execution_log WHERE owner=? AND agent=? AND session=?')
        .run(owner, agent, session)
    },
    removeAgent(owner: string, agent: string) {
      return Number(
        database().prepare('DELETE FROM execution_log WHERE owner=? AND agent=?').run(owner, agent)
          .changes,
      )
    },
    close() {
      db?.close()
    },
  }
}
