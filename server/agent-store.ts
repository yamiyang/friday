import { createHash, createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { boardSchema } from './cards/boards'
import { organizationSchema } from './organization'
import { contactSchema } from './contacts'
import { transcriptSchema } from './conversation/transcripts'
import { imageSchema } from './images'

export type AgentProfile = {
  id: string
  name: string
  gender: string
  persona: string
}
const friday: AgentProfile = { id: 'default', name: 'Friday', gender: '', persona: '' }
export type Model = { baseURL: string; model: string; apiKey: string }
export type Profile = { model: Model | null; agents: AgentProfile[]; detached?: boolean }
type LegacyProfile = Omit<Profile, 'agents'> & { primary?: AgentProfile; friends: AgentProfile[] }
type Settings = Omit<Profile, 'agents'> & { revision?: string }

const schema = `
CREATE TABLE IF NOT EXISTS owners (
 owner TEXT PRIMARY KEY, payload BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS agents (
 owner TEXT NOT NULL REFERENCES owners(owner) ON DELETE CASCADE,
 id TEXT NOT NULL, position INTEGER NOT NULL, payload BLOB NOT NULL,
 PRIMARY KEY(owner,id)
);

`

function database(root: string) {
  const path = join(root, 'agent.db')
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const file = lstatSync(path + suffix, { throwIfNoEntry: false })
    if (file && (!file.isFile() || file.nlink !== 1)) throw Error('Invalid Agent database path')
  }
  closeSync(openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600))
  chmodSync(path, 0o600)
  const db = new DatabaseSync(path)
  try {
    const version = db.prepare('PRAGMA user_version').get()!.user_version
    if (version !== 0 && version !== 1) throw Error('Unsupported Agent database version')
    db.exec(
      'PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;',
    )
    db.exec(
      'BEGIN IMMEDIATE;' +
        schema +
        transcriptSchema +
        imageSchema +
        boardSchema +
        contactSchema +
        organizationSchema +
        'PRAGMA user_version=1; COMMIT;',
    )
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function decrypt<T>(key: Buffer, data: Uint8Array, label?: string) {
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 })
  if (label !== undefined) decipher.setAAD(Buffer.from(label))
  decipher.setAuthTag(data.subarray(12, 28))
  const plain = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()])
  return JSON.parse(plain.toString('utf8')) as T
}

function legacy(path: string, token: string): Profile | undefined {
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (!file) return
  if (!file.isFile() || file.nlink !== 1 || file.size > 2 * 1024 * 1024)
    throw Error('Invalid profile file')
  const descriptor = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  let data: Buffer
  try {
    data = readFileSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
  const key = Buffer.from(hkdfSync('sha256', token, 'Friday Chat', 'personal profile v1', 32))
  const profile = decrypt<Profile | LegacyProfile>(key, data)
  if ('agents' in profile) return profile
  const { primary = friday, friends, ...settings } = profile
  return { ...settings, agents: [primary, ...friends] }
}

function browser(db: DatabaseSync, directory: string, token: string) {
  const owner = createHash('sha256').update(token).digest('hex')
  const key = Buffer.from(hkdfSync('sha256', token, 'Friday Chat', 'agent database v1', 32))
  const codec = {
    seal(label: string, value: unknown) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(label))
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(value), 'utf8'),
        cipher.final(),
      ])
      return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext])
    },
    open<T>(label: string, data: Uint8Array) {
      return decrypt<T>(key, data, label)
    },
  }
  function settings() {
    const row = db.prepare('SELECT payload FROM owners WHERE owner=?').get(owner)
    return row && codec.open<Settings>('settings', row.payload as Uint8Array)
  }
  function load(): Profile {
    const current = settings()
    if (!current) {
      const path = join(directory, owner + '.bin')
      const imported = legacy(path, token)
      const initial = imported ?? { model: null, agents: [friday] }
      save(initial)
      // Never retire the only readable profile before its SQLite transaction commits.
      if (imported) renameSync(path, path + '.migrated')
      return { ...initial, agents: roster() }
    }
    const { revision, ...profile } = current
    return { ...profile, agents: roster() }
  }
  function roster() {
    return db
      .prepare('SELECT id,payload FROM agents WHERE owner=? ORDER BY position')
      .all(owner)
      .map(({ id, payload }) => {
        const { name, gender, persona } = codec.open<AgentProfile>(
          'agent:' + id,
          payload as Uint8Array,
        )
        return { id: String(id), name, gender, persona }
      })
  }
  function save({ agents, ...profile }: Profile) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(
        'INSERT INTO owners VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET payload=excluded.payload',
      ).run(owner, codec.seal('settings', profile))
      // REPLACE would cascade through all the conversations of an edited Agent.
      const upsert = db.prepare(`INSERT INTO agents(owner,id,position,payload) VALUES(?,?,?,?)
     ON CONFLICT(owner,id) DO UPDATE SET position=excluded.position,payload=excluded.payload`)
      for (const { id } of db.prepare('SELECT id FROM agents WHERE owner=?').all(owner)) {
        if (!agents.some((a) => a.id === id))
          db.prepare('DELETE FROM agents WHERE owner=? AND id=?').run(owner, id!)
      }
      agents.forEach(({ id, name, gender, persona }, i) => {
        upsert.run(owner, id, i, codec.seal('agent:' + id, { id, name, gender, persona }))
      })
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return { owner, codec, load, save }
}

export function openAgentStore(root: string) {
  const directory = join(root, 'personal')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (!lstatSync(directory).isDirectory()) throw Error('Invalid personal profile directory')
  chmodSync(directory, 0o700)
  const db = database(root)
  return {
    db,
    browser: (token: string) => browser(db, directory, token),
    close() {
      if (db.isOpen) db.close()
    },
  }
}
