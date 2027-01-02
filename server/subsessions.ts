import type { DatabaseSync } from 'node:sqlite'
import type { PluginContext, ToolProvider } from '@kinyo/being/client'
import { parseSessionId } from './sessions'

export const subsessionSchema = `
CREATE TABLE IF NOT EXISTS archived_a2a (
  owner TEXT NOT NULL,
  session_id TEXT NOT NULL,
  archived_at INTEGER NOT NULL,
  PRIMARY KEY(owner, session_id)
);
`

export function a2aTarget(session: string) {
  const parsed = parseSessionId(session)
  if (parsed?.source !== 'a2a' || parsed.session.startsWith('group:')) return
  return parsed
}

export function archiveA2A(db: DatabaseSync, owner: string, session: string) {
  db.prepare(
    'INSERT INTO archived_a2a(owner,session_id,archived_at) VALUES(?,?,?) ON CONFLICT(owner,session_id) DO UPDATE SET archived_at=excluded.archived_at',
  ).run(owner, session, Date.now())
}

export function restoreA2A(db: DatabaseSync, owner: string, session: string) {
  db.prepare('DELETE FROM archived_a2a WHERE owner=? AND session_id=?').run(owner, session)
}

export function removeArchivedA2A(db: DatabaseSync, owner: string, beingName: string) {
  const rows = db
    .prepare('SELECT session_id FROM archived_a2a WHERE owner=?')
    .all(owner) as { session_id: string }[]
  let removed = 0
  for (const row of rows) {
    const parsed = parseSessionId(row.session_id)
    if (parsed?.source !== 'a2a' || parsed.beingName !== beingName) continue
    removed += Number(
      db.prepare('DELETE FROM archived_a2a WHERE owner=? AND session_id=?').run(owner, row.session_id)
        .changes,
    )
  }
  return removed
}

export function archivedA2A(db: DatabaseSync, owner: string): { session: string; archivedAt: number }[] {
  return db
    .prepare(
      'SELECT session_id AS session, archived_at AS archivedAt FROM archived_a2a WHERE owner=? ORDER BY archived_at DESC, session_id',
    )
    .all(owner) as unknown as { session: string; archivedAt: number }[]
}

/** Chat-owned tools that let a Being tidy its own A2A sub-sessions without deleting them. */
export function subsessionTools(db: DatabaseSync) {
  return ({ name, device }: PluginContext): ToolProvider => {
    const owner = device!
    const act = (op: 'archive' | 'restore') => ({ session }: { session?: unknown }) => {
      if (typeof session !== 'string' || !session) return JSON.stringify({ ok: false, error: 'INVALID_SESSION' })
      const target = a2aTarget(session)
      if (!target) return JSON.stringify({ ok: false, error: 'NOT_A2A' })
      if (target.beingName !== name)
        return JSON.stringify({ ok: false, error: 'FORBIDDEN_SESSION' })
      if (op === 'archive') archiveA2A(db, owner, session)
      else restoreA2A(db, owner, session)
      return JSON.stringify({ ok: true, [op === 'archive' ? 'archived' : 'restored']: true, session })
    }
    return {
      name: 'chat.subsessions',
      version: '1',
      tools: [
        {
          name: 'chat.subsessions.archive',
          description:
            'Archive (hide) one of your A2A sub-sessions from the default Chat list. Only A2A sessions can be archived; nothing is deleted and it can be restored later.',
          fields: ['session'],
          write: false,
          approval: false,
          execute: act('archive'),
        },
        {
          name: 'chat.subsessions.restore',
          description:
            'Restore one of your previously archived A2A sub-sessions so it appears in the default Chat list again.',
          fields: ['session'],
          write: false,
          approval: false,
          execute: act('restore'),
        },
      ],
    }
  }
}
