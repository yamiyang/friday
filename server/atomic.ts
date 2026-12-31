import type { DatabaseSync } from 'node:sqlite'
export function atomic<T>(db: DatabaseSync, work: () => T) {
  db.exec('SAVEPOINT transcript')
  try {
    const result = work()
    db.exec('RELEASE transcript')
    return result
  } catch (error) {
    db.exec('ROLLBACK TO transcript; RELEASE transcript')
    throw error
  }
}
