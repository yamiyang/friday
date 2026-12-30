import { randomUUID, createHash, hkdfSync, randomBytes, createCipheriv } from 'node:crypto'
import {
  mkdtemp,
  rm,
  writeFile,
  symlink,
  link,
  readFile,
  stat,
  mkdir,
  readdir,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, test, expect } from 'vitest'
import { openAgentStore } from '../server/agent-store'

const token = randomUUID(),
  guest = randomUUID()
const defaults = {
  model: null,
  agents: [{ id: 'default', name: 'Friday', gender: '', persona: '' }],
}
const provider = { baseURL: 'https://model.invalid/v1', model: 'model1', apiKey: randomUUID() }
const member = {
  id: randomUUID(),
  name: 'Voice' + randomUUID(),
  gender: 'she',
  persona: 'Assistant',
  memory: 'Memory' + randomUUID(),
  skills: ['poetry'],
}
const saved = { model: provider, agents: [...defaults.agents, member] }
const dirs: string[] = []
const stores = new Set<ReturnType<typeof openAgentStore>>()
async function prepare() {
  const root = await mkdtemp(join(tmpdir(), 'agent-store-'))
  dirs.push(root)
  const directory = join(root, 'personal')
  await mkdir(directory)
  const path = join(root, 'agent.db')
  const open = () => {
    const store = openAgentStore(root)
    stores.add(store)
    return store
  }
  return { root, directory, path, open }
}
afterEach(async () => {
  for (const store of stores) store.close()
  stores.clear()
  for (const root of dirs.splice(0)) await rm(root, { recursive: true, force: true })
})
test('stores identities, model overrides and manual notes separately, encrypted and scoped to the owner', async () => {
  const { open, path, root } = await prepare()
  const store = open()
  const own = store.browser(token),
    other = store.browser(guest)
  expect(own.load()).toEqual(defaults)
  own.save(saved)
  expect(other.load()).toEqual(defaults)
  other.save({ ...saved, model: null, agents: [{ ...member, memory: 'separate' }] })
  expect(own.load()).toEqual(saved)
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  for (const name of (await readdir(root)).filter((f) => f.startsWith('agent.db'))) {
    const data = await readFile(join(root, name))
    for (const marker of [member.name, member.memory, token, provider.apiKey, provider.baseURL])
      expect(data.includes(marker)).toBe(false)
  }
  expect(store.db.prepare('SELECT count(*) AS n FROM memories').get()).toEqual({ n: 2 })
  expect(store.db.prepare('SELECT count(*) AS n FROM agents').get()).toEqual({ n: 3 })
  const sealed = own.codec.seal('a', { private: 42 })
  expect(own.codec.open('a', sealed)).toEqual({ private: 42 })
  expect(() => own.codec.open('b', sealed)).toThrow()
  expect(() => other.codec.open('a', sealed)).toThrow()
  const scope = own.scope(provider, member)
  const otherScope = other.scope(provider, member)
  expect(otherScope).not.toEqual(scope)
  store.close()
  const next = open()
  const user = next.browser(token)
  expect(user.load()).toEqual(saved)
  expect(user.scope(provider, member)).toEqual(scope)
  expect(user.scope({ ...provider, apiKey: randomUUID() }, member)).not.toEqual(scope)
  expect(user.scope(provider, { ...member, memory: '' })).not.toEqual(scope)
  user.save({ ...saved, agents: [member] })
  expect(user.scope(provider, member)).toEqual(scope)
  user.save({ ...saved, model: null, detached: true, agents: [{ ...member, memory: '' }] })
  expect(user.load()).toEqual({ model: null, detached: true, agents: [{ ...member, memory: '' }] })
  user.save(saved)
  expect(user.scope(provider, member)).not.toEqual(scope)
  user.save({ model: null, agents: [] })
  expect(user.load()).toEqual({ model: null, agents: [] })
  expect(next.db.prepare('SELECT count(*) AS n FROM memories').get()).toEqual({ n: 1 })
  expect(next.browser(guest).load().agents[0]!.memory).toBe('separate')
})
test('Rolls back a rejected profile write and authenticates the remaining data', async () => {
  const { open } = await prepare()
  const store = open(),
    user = store.browser(token)
  user.save(saved)
  store.db.exec(
    "CREATE TRIGGER deny BEFORE INSERT ON agents BEGIN SELECT RAISE(ABORT, 'blocked'); END;",
  )
  expect(() => user.save({ model: null, agents: [{ ...member, id: randomUUID() }] })).toThrow()
  expect(user.load()).toEqual(saved)
  store.db.exec('UPDATE memories SET payload=randomblob(40)')
  expect(() => user.load()).toThrow()
})
test.each(['agent.db', 'agent.db-wal', 'agent.db-shm', 'agent.db-journal'])(
  'rejects redirected SQLite paths %s',
  async (name) => {
    const { root, open } = await prepare()
    const dest = join(root, 'target')
    await writeFile(dest, 'unrelated')
    await symlink(dest, join(root, name))
    expect(open).toThrow()
    expect(await readFile(dest, 'utf8')).toEqual('unrelated')
  },
)
test('rejects hard links and incompatible schema versions without changing unrelated files', async () => {
  const { root, path, open } = await prepare()
  const dest = join(root, 'db')
  const db = new DatabaseSync(dest)
  db.exec('PRAGMA user_version=999')
  db.close()
  await link(dest, path)
  expect(open).toThrow()
  await rm(dest)
  expect(open).toThrow()
})
test('imports the previous encrypted roster once, then uses SQLite even for empty profiles', async () => {
  const { open, directory } = await prepare()
  const path = join(directory, createHash('sha256').update(token).digest('hex') + '.bin')
  const key = Buffer.from(hkdfSync('sha256', token, 'Friday Chat', 'personal profile v1', 32))
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const bytes = Buffer.concat([cipher.update(JSON.stringify(saved)), cipher.final()])
  const raw = Buffer.concat([nonce, cipher.getAuthTag(), bytes])
  await writeFile(path, raw)
  const store = open()
  const user = store.browser(token)
  expect(user.load()).toEqual(saved)
  expect(await readFile(path + '.migrated')).toEqual(raw)
  user.save({ model: null, agents: [] })
  store.close()
  await writeFile(path, raw)
  expect(open().browser(token).load()).toEqual({ model: null, agents: [] })
})
test('reloading a profile preserves the context scope even when memory and grants were reordered', async () => {
  const { open } = await prepare()
  const user = open().browser(token)
  user.save(saved)
  const fromDb = user.load().agents[1]!
  expect(user.scope(provider, member)).toBe(user.scope(provider, fromDb))
  const { memory, ...withoutNote } = member
  user.save({ ...saved, agents: [withoutNote] })
  expect(user.load().agents).toEqual([withoutNote])
})
