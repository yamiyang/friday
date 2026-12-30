import { createCipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { startChat } from '../server/host'
import type { PersonalOptions } from '../server/personal'

const owner = randomUUID()
const other = randomUUID()
const model = {
  baseURL: 'https://model.invalid/v1',
  model: 'personal-fixture',
  apiKey: randomUUID(),
}
const publicModel = { baseURL: model.baseURL, model: model.model }
const friend = { id: randomUUID(), name: 'Ivy', gender: 'she/her', persona: 'Answer with haiku.' }
const second = { id: randomUUID(), name: 'Alex', gender: '', persona: '' }
const friday = { id: 'default', name: 'Friday', gender: '', persona: '' }
const empty = { model: null, agents: [friday] }
const home = '/local/v1/'
const session = randomUUID()
function heads(preview = 'test', id = 'default') {
  return { history: { [id]: { session, preview, updatedAt: expect.any(Number) } } }
}
const roots: string[] = []
const servers = new Set<Awaited<ReturnType<typeof startChat>>>()
afterEach(async () => {
  for (const server of servers) await server.close()
  servers.clear()
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function prepare() {
  const root = await mkdtemp(join(tmpdir(), 'friday-personal-'))
  roots.push(root)
  const dist = join(root, 'web')
  await mkdir(dist)
  await writeFile(join(dist, 'index.html'), '<html><head></head><body>Chat</body></html>')
  const env = {
    FRIDAY_PERSONAL: '1',
    HOST: '127.0.0.1',
    PORT: '0',
    FRIDAY_CHAT_ORIGIN: 'http://127.0.0.1:0',
    FRIDAY_DB: join(root, 'data', 'messages.db'),
    FRIDAY_WORKSPACE: root,
  }
  const directory = join(root, 'data', 'personal')
  return { root, dist, env, directory }
}

function answer(content = 'hello') {
  return Response.json({
    choices: [{ finish_reason: 'stop', message: { content } }],
    usage: { completion_tokens: 1, prompt_tokens: 10 },
  })
}

async function fixture(
  prepared?: Awaited<ReturnType<typeof prepare>>,
  capacity = 64,
  agent?: PersonalOptions['agent'],
  options: PersonalOptions = {},
) {
  const files = prepared ?? (await prepare())
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => answer())
  const host = await startChat(files.env, files.dist, {
    transport,
    maxBridges: capacity,
    agent,
    ...options,
  })
  servers.add(host)
  const base = 'http://127.0.0.1:' + host.port
  function request(path: string, init?: RequestInit) {
    return fetch(base + path, init)
  }
  const auth = (token: string = owner) => ({ authorization: 'Bearer ' + token })
  const post = (path: string, body: unknown = {}, token: string = owner) =>
    request(path, {
      method: 'POST',
      headers: { origin: base, ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const save = (body: unknown = model, token: string = owner) => post(home + 'model', body, token)
  const create = (agent: unknown, token: string = owner) =>
    post(home + 'agents', { op: 'create', agent }, token)
  const update = (agent: unknown, token: string = owner) =>
    post(home + 'agents', { op: 'update', agent }, token)
  const remove = (id: string, token: string = owner) =>
    post(home + 'agents', { op: 'delete', id }, token)
  const info = (id = 'default', token: string = owner) =>
    request('/local/' + id + '/v1/info', { headers: auth(token) })
  const run = (id = 'default', message = 'test', token: string = owner) =>
    post('/local/' + id + '/v1/run', { session, message }, token)
  async function send(id = 'default', message = 'test', token: string = owner) {
    const res = await run(id, message, token)
    expect(res.status).toBe(200)
    const stream = (await res.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(stream.at(-1)).toMatchObject({ type: 'done' })
    return JSON.parse(String(transport.mock.calls.at(-1)![1]!.body))
  }
  async function stop() {
    servers.delete(host)
    await host.close()
  }
  return {
    files,
    base,
    request,
    auth,
    post,
    save,
    create,
    update,
    remove,
    info,
    run,
    send,
    transport,
    stop,
  }
}

test('personal service has a dedicated launch mode and marks only personal HTML', async () => {
  const files = await prepare()
  const { dist, env } = files
  for (const bad of [
    { HOST: '0.0.0.0' },
    { FRIDAY_CHAT_ORIGIN: 'https://external.invalid' },
    { FRIDAY_CHAT_ORIGIN: 'http://localhost.evil' },
    { FRIDAY_WITH_AGENT: '1' },
    { PORT: '8080', FRIDAY_CHAT_ORIGIN: 'http://localhost:9999' },
    { PORT: '8080', FRIDAY_CHAT_ORIGIN: 'http://localhost' },
    { PORT: '8080', FRIDAY_CHAT_ORIGIN: 'https://localhost' },
  ]) {
    await expect(startChat({ ...env, ...bad }, dist)).rejects.toThrow('FRIDAY_PERSONAL')
  }
  const local = await fixture(files)
  expect(await (await local.request('/')).text()).toContain(
    '<meta name="friday-mode" content="personal"></head>',
  )
  expect((await local.request('/agent/v1/info')).status).toBe(404)
  await local.stop()
  const shared = await startChat({ ...env, FRIDAY_PERSONAL: '0' }, dist)
  servers.add(shared)
  const base = 'http://127.0.0.1:' + shared.port
  expect(await (await fetch(base + '/')).text()).not.toContain('friday-mode')
  expect((await fetch(base + home + 'state')).status).toBe(404)
})

test('a fixed local origin works without rewriting a minimal HTML fixture', async () => {
  const initial = await fixture()
  const { base, files } = initial
  await initial.stop()
  files.env.PORT = new URL(base).port
  files.env.FRIDAY_CHAT_ORIGIN = base
  await writeFile(join(files.dist, 'index.html'), '<title>Friday</title>')
  const next = await fixture(files)
  expect(await (await next.request('/')).text()).toBe('<title>Friday</title>')
  expect(await (await next.post(home + 'state')).json()).toEqual(empty)
})

test('refuses a redirected profile directory before processing any credentials', async () => {
  const files = await prepare()
  await mkdir(join(files.root, 'data'))
  await symlink(files.dist, files.directory, 'dir')
  await expect(startChat(files.env, files.dist)).rejects.toThrow(
    'Invalid personal profile directory',
  )
})

test('loopback host and Origin must match exactly, including port and method', async () => {
  const { base, request, auth, post } = await fixture()
  const path = home + 'state'
  for (const origin of [undefined, 'null', base + '0', 'http://localhost:' + new URL(base).port]) {
    const res = await request(path, {
      method: 'POST',
      headers: { ...auth(), ...(origin ? { origin } : {}) },
    })
    expect(res.status).toBe(403)
    expect(res.headers.get('cache-control')).toBe('no-store')
  }
  for (const headers of [
    { origin: 'https://foreign.invalid' },
    { 'sec-fetch-site': 'cross-site' },
  ] as Record<string, string>[])
    expect(
      (await request('/local/default/v1/info', { headers: { ...auth(), ...headers } })).status,
    ).toBe(403)
  const mismatch = await new Promise<number | undefined>((resolve, reject) => {
    httpRequest(
      base + path,
      { method: 'POST', headers: { ...auth(), origin: base, host: 'evil.invalid' } },
      (res) => {
        res.resume()
        resolve(res.statusCode)
      },
    )
      .on('error', reject)
      .end()
  })
  expect(mismatch).toBe(403)
  expect((await request('/local/default/v1/info')).status).toBe(401)
  expect((await post(path, {}, 'not-a-uuid')).status).toBe(401)
  expect((await request(path, { headers: auth() })).status).toBe(404)
  expect((await post(home + 'unknown')).status).toBe(404)
  expect((await post(home + 'state?token=' + owner)).status).toBe(404)
  expect(
    (await request(path, { method: 'POST', headers: { ...auth(), origin: base }, body: '{}' }))
      .status,
  ).toBe(415)
  expect(
    (
      await request(path, {
        method: 'POST',
        headers: { ...auth(), origin: base, 'content-type': 'application/json' },
        body: '{',
      })
    ).status,
  ).toBe(400)
  expect((await post(path, { large: 'x'.repeat(300000) })).status).toBe(413)
  expect((await post(path, { extra: true })).status).toBe(400)
  expect(await (await post(path)).json()).toEqual(empty)
})

test('browser secrets stay out of responses, filenames, raw storage and other profiles across restart', async () => {
  const f = await fixture()
  expect((await f.info()).status).toBe(409)
  expect((await f.run()).status).toBe(409)
  expect(await (await f.save()).json()).toEqual({ model: publicModel, agents: [friday] })
  const expected = { model: publicModel, agents: [friday, friend] }
  expect(await (await f.create(friend)).json()).toEqual(expected)
  expect(f.transport).not.toHaveBeenCalled()
  const { directory } = f.files
  expect(await readdir(directory)).toEqual([])
  const root = join(f.files.root, 'data')
  expect((await stat(directory)).mode & 0o777).toBe(0o700)
  for (const name of (await readdir(root)).filter((name) => name.startsWith('agent.db'))) {
    const path = join(root, name)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const raw = await readFile(path)
    for (const value of [owner, model.apiKey, friend.persona])
      expect(raw.includes(value)).toBe(false)
  }
  expect(await (await f.post(home + 'state', {}, other)).json()).toEqual(empty)
  expect((await f.info('default', other)).status).toBe(409)
  await f.stop()
  const restarted = await fixture(f.files)
  expect(await (await restarted.post(home + 'state')).json()).toEqual(expected)
  expect(await (await restarted.info(friend.id)).json()).toEqual({
    name: friend.name,
    model: model.model,
    tools: ['introspect'],
  })
  expect(await (await restarted.post(home + 'reset')).json()).toEqual({
    model: null,
    agents: [friday, friend],
  })
  expect((await restarted.info()).status).toBe(409)
  expect((await restarted.save(publicModel)).status).toBe(400)
})

test('model validation refuses ambiguous fields, insecure endpoints and migrating a saved key', async () => {
  const { save, post, transport, send } = await fixture()
  for (const payload of [
    null,
    [],
    {},
    publicModel,
    { ...model, extra: true },
    { ...model, baseURL: 42 },
    { ...model, baseURL: 'http://insecure.invalid' },
    { ...model, baseURL: 'https://user@model.invalid' },
    { ...model, model: '' },
    { ...model, model: 1 },
    { ...model, apiKey: null },
    { ...model, apiKey: 42 },
    { ...model, apiKey: 'bad key' },
    { ...model, apiKey: owner },
    { ...model, model: model.apiKey },
  ]) {
    const res = await save(payload)
    expect(res.status).toBe(400)
    expect(await res.text()).not.toContain(model.apiKey)
  }
  expect(await (await post(home + 'state')).json()).toEqual(empty)
  expect((await save()).status).toBe(200)
  expect((await save({ ...publicModel, model: 'updated' })).status).toBe(200)
  expect((await save({ ...publicModel, apiKey: '  ' })).status).toBe(200)
  for (const baseURL of ['https://other.invalid/v1', model.baseURL + '/']) {
    expect((await save({ ...publicModel, baseURL })).status).toBe(400)
    expect((await save({ ...publicModel, baseURL, apiKey: '' })).status).toBe(400)
  }
  expect(transport).not.toHaveBeenCalled()
  await send()
  const [url, init] = transport.mock.calls[0]!
  expect(url).toBe(model.baseURL + '/chat/completions')
  expect(new Headers(init!.headers).get('authorization')).toBe('Bearer ' + model.apiKey)
})

test('Agent mutations validate one profile at a time and reject stale or ambiguous changes', async () => {
  const f = await fixture()
  expect((await f.create(friend)).status).toBe(200)
  for (const invalid of [
    null,
    [],
    {},
    friend,
    { ...friend, id: friend.id.toUpperCase() },
    { ...friend, id: 'default' },
    { ...friend, id: 'not-an-id' },
    { ...second, name: ' ' },
    { ...second, name: 'x'.repeat(41) },
    { ...second, gender: 'x'.repeat(21) },
    { ...second, persona: 'x'.repeat(2001) },
    { ...second, gender: 0 },
    { ...second, extra: true },
  ])
    expect((await f.create(invalid)).status).toBe(400)
  for (const invalid of [
    { op: 'delete', id: 'missing' },
    { op: 'delete', id: second.id },
    { op: 'delete', id: 'default', agent: second },
    { op: 'update', agent: second },
    { op: 'update', agent: friend, id: 'default' },
    { op: 'replace', agent: second },
    { agent: second },
    { op: 'create' },
    { agents: [friend, second] },
  ])
    expect((await f.post(home + 'agents', invalid)).status).toBe(400)
  expect((await f.post(home + 'friends', { friends: [] })).status).toBe(404)
  expect(await (await f.post(home + 'state')).json()).toEqual({
    model: null,
    agents: [friday, friend],
  })
  expect((await f.remove(friend.id)).status).toBe(200)
  expect((await f.update(friend)).status).toBe(400)
  expect((await f.remove(friend.id)).status).toBe(400)
  expect(await (await f.post(home + 'state')).json()).toEqual(empty)
})

test('concurrent edits preserve each other and capacity counts every Agent equally', async () => {
  const f = await fixture()
  const max = Array.from({ length: 20 }, () => ({
    ...friend,
    id: randomUUID(),
    persona: '界'.repeat(2000),
  }))
  const concurrent = await Promise.all(max.map((agent) => f.create(agent)))
  for (const result of concurrent) expect(result.status).toBe(200)
  expect((await f.create(second)).status).toBe(400)
  const renamed = { ...friday, name: 'Nova' }
  const state = await (await f.update(renamed)).json()
  expect(state.agents).toHaveLength(21)
  expect(state.agents[0]).toEqual(renamed)
  expect(state.agents.slice(1)).toEqual(expect.arrayContaining(max))
  expect((await f.remove('default')).status).toBe(200)
  expect((await f.create(second)).status).toBe(200)
  expect((await f.create(friend)).status).toBe(400)
})

test('Friday is only the initial Agent and deleting the last one survives restart and model changes', async () => {
  const f = await fixture()
  expect(await (await f.post(home + 'state')).json()).toEqual(empty)
  expect(await (await f.remove('default')).json()).toEqual({ model: null, agents: [] })
  expect((await f.update(friday)).status).toBe(400)
  expect((await f.create(friday)).status).toBe(400)
  expect((await f.info()).status).toBe(404)
  expect(await (await f.save()).json()).toEqual({ model: publicModel, agents: [] })
  await f.stop()
  const next = await fixture(f.files)
  expect((await next.run()).status).toBe(404)
  expect(await (await next.post(home + 'reset')).json()).toEqual({ model: null, agents: [] })
  expect(await (await next.create(friend)).json()).toEqual({ model: null, agents: [friend] })
  expect((await next.info()).status).toBe(404)
  expect((await next.info(friend.id)).status).toBe(409)
  expect(await (await next.post(home + 'state', {}, other)).json()).toEqual(empty)
})

test('agent sessions are isolated by token and character even when a session ID is reused', async () => {
  const { save, send, post, create, update, remove, info, transport } = await fixture()
  await Promise.all([save(), create(friend), create(second)])
  await save({ ...model, apiKey: randomUUID() }, other)
  expect((await info(friend.id, other)).status).toBe(404)
  expect((await info('bad-id')).status).toBe(404)
  const first = await send(friend.id, 'from Ivy')
  expect(first.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual([
    'introspect',
  ])
  expect(first.messages[0].content).toContain(friend.persona)
  expect(first.messages[0].content).toContain(friend.gender)
  expect(first.messages[0].content).toContain(friend.name)
  expect((await send(second.id, 'from Alex')).messages).toHaveLength(2)
  const plain = await send('default', 'from default')
  expect(plain.messages[0].content).not.toContain(friend.name)
  expect(plain.messages).toHaveLength(2)
  expect((await send('default', 'from second browser', other)).messages).toHaveLength(2)
  expect(
    (await post('/local/default/v1/approve', { session, id: randomUUID(), allow: true })).status,
  ).toBe(409)
  await update({ ...friend, persona: 'Be concise.' })
  const changed = await send(friend.id)
  expect(changed.messages).toHaveLength(2)
  expect(changed.messages[0].content).toContain('Be concise.')
  expect((await send(second.id)).messages[1].content).toBe('from Alex')
  await save()
  expect((await send('default')).messages[1].content).toBe('from default')
  await save({ ...model, apiKey: randomUUID() })
  expect((await send('default')).messages).toHaveLength(2)
  expect((await send('default', 'next', other)).messages[1].content).toBe('from second browser')
  await remove(friend.id)
  expect((await info(friend.id)).status).toBe(404)
  expect(
    JSON.stringify(transport.mock.calls.map((call) => JSON.parse(String(call[1]!.body)))),
  ).not.toContain(owner)
})

test('the least recently used idle agent is evicted while an active stream retains its slot', async () => {
  const { save, create, send, info, transport, run } = await fixture(undefined, 1)
  await save()
  await create(friend)
  await send()
  await send(friend.id)
  expect((await send()).messages).toHaveLength(4)
  transport.mockImplementationOnce(
    (_url, init) =>
      new Promise((_, reject) =>
        init!.signal!.addEventListener('abort', () => reject(Error('aborted'))),
      ),
  )
  const live = await run()
  expect((await info(friend.id)).status).toBe(429)
  await live.body!.cancel()
  await vi.waitFor(async () => expect((await info(friend.id)).status).toBe(200))
})

test('reset aborts a live personal turn and removes its cached credentials', async () => {
  const { save, run, post, transport, info } = await fixture()
  await save()
  const stopped = vi.fn()
  transport.mockImplementationOnce(
    (_url, init) =>
      new Promise((_, reject) =>
        init!.signal!.addEventListener('abort', () => {
          stopped()
          reject(Error('reset'))
        }),
      ),
  )
  const live = await run()
  expect(await (await post(home + 'reset')).json()).toEqual({ ...empty, ...heads() })
  await vi.waitFor(() => expect(stopped).toHaveBeenCalledOnce())
  await live.body!.cancel().catch(() => undefined)
  expect((await info()).status).toBe(409)
})

test('stored profiles reject tampering and symlinks without returning filesystem details', async () => {
  const { files, post } = await fixture()
  const { directory } = files
  const path = join(directory, digest(owner) + '.bin')
  await writeFile(path, randomBytes(72))
  for (const kind of ['corrupt', 'symlink']) {
    if (kind === 'symlink') {
      await rename(path, path + '.old')
      await symlink(path + '.old', path)
    }
    const result = await post(home + 'state')
    expect(result.status).toBe(503)
    expect(await result.text()).not.toContain(directory)
  }
})

const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const inherited = { model: 'agent-fixture', baseURL: 'https://agent.invalid/v1' }
const linkedState = { agent: 'linked', model: inherited, agents: [friday] }
function mockAgent() {
  return { ...inherited, apiKey: randomUUID(), owner: digest(owner) }
}
test('a linked Agent is a read-only fallback only for the bound browser', async () => {
  const agent = mockAgent()
  const f = await fixture(undefined, 64, agent)
  expect(await (await f.post(home + 'state')).json()).toEqual(linkedState)
  expect(await (await f.info()).json()).toEqual({
    name: 'Friday',
    model: agent.model,
    tools: ['introspect'],
  })
  expect(await (await f.post(home + 'state', {}, other)).json()).toEqual(empty)
  expect((await f.info('default', other)).status).toBe(409)
  expect((await f.post(home + 'inherit', {}, other)).status).toBe(404)
  expect((await f.save(inherited, other)).status).toBe(400)
  for (const payload of [inherited, { ...inherited, apiKey: '' }, { ...inherited, apiKey: ' ' }])
    expect((await f.save(payload)).status).toBe(400)
  expect(f.transport).not.toHaveBeenCalled()
  expect(await readdir(f.files.directory)).toEqual([])
  expect(await (await f.create(friend)).json()).toEqual({
    ...linkedState,
    agents: [friday, friend],
  })
  const first = await f.send(friend.id, 'first')
  expect(first.model).toBe(inherited.model)
  expect(first.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual([
    'introspect',
  ])
  const [url, init] = f.transport.mock.calls[0]!
  expect(url).toBe(inherited.baseURL + '/chat/completions')
  expect(new Headers(init!.headers).get('authorization')).toBe('Bearer ' + agent.apiKey)
  expect(String(init!.body)).not.toContain(agent.apiKey)
  expect(await (await f.post(home + 'inherit')).json()).toEqual({
    ...linkedState,
    ...heads('first', friend.id),
    agents: [friday, friend],
  })
  expect((await f.send(friend.id)).messages[1].content).toBe('first')
  await f.stop()
  const unlinked = await fixture(f.files)
  expect(await (await unlinked.post(home + 'state')).json()).toEqual({
    ...heads('test', friend.id),
    model: null,
    agents: [friday, friend],
  })
  expect((await unlinked.info(friend.id)).status).toBe(409)
  expect((await unlinked.save(inherited)).status).toBe(400)
  expect((await unlinked.post(home + 'inherit')).status).toBe(404)
})

test('manual override, reset and reconnect keep a separate key and invalidate obsolete sessions', async () => {
  const agent = mockAgent()
  const f = await fixture(undefined, 64, agent)
  await f.send('default', 'inherited')
  const custom = { ...inherited, apiKey: randomUUID() }
  expect(await (await f.save(custom)).json()).toEqual({
    ...linkedState,
    ...heads('inherited'),
    agent: 'available',
  })
  expect((await f.send('default', 'custom')).messages).toHaveLength(2)
  expect(new Headers(f.transport.mock.calls.at(-1)![1]!.headers).get('authorization')).toBe(
    'Bearer ' + custom.apiKey,
  )
  expect((await f.save(inherited)).status).toBe(200)
  expect((await f.send()).messages[1].content).toBe('custom')
  expect((await f.post(home + 'inherit', { unexpected: true })).status).toBe(400)
  expect(await (await f.post(home + 'inherit')).json()).toEqual({ ...linkedState, ...heads() })
  expect((await f.send()).messages).toHaveLength(2)
  expect(new Headers(f.transport.mock.calls.at(-1)![1]!.headers).get('authorization')).toBe(
    'Bearer ' + agent.apiKey,
  )
  expect(await (await f.post(home + 'reset')).json()).toEqual({
    ...empty,
    ...heads(),
    agent: 'available',
  })
  expect((await f.info()).status).toBe(409)
  expect(await (await f.post(home + 'inherit')).json()).toEqual({ ...linkedState, ...heads() })
  expect((await f.send()).messages).toHaveLength(2)
  await f.post(home + 'reset')
  await f.stop()
  const restarted = await fixture(f.files, 64, agent)
  expect(await (await restarted.post(home + 'state')).json()).toEqual({
    ...empty,
    ...heads(),
    agent: 'available',
  })
  expect((await restarted.save(inherited)).status).toBe(400)
  expect((await restarted.run()).status).toBe(409)
  expect(await (await restarted.post(home + 'inherit')).json()).toEqual({
    ...linkedState,
    ...heads(),
  })
  expect((await restarted.info()).status).toBe(200)
})

test('a preexisting custom model wins over a newly available Agent and reset persists without it', async () => {
  const standalone = await fixture()
  await standalone.save()
  await standalone.post(home + 'reset', {}, other)
  await standalone.stop()
  const f = await fixture(standalone.files, 64, mockAgent())
  expect(await (await f.post(home + 'state')).json()).toEqual({
    model: publicModel,
    agent: 'available',
    agents: [friday],
  })
  expect((await f.send()).model).toBe(model.model)
  expect(await (await f.post(home + 'reset', {}, other)).json()).toEqual(empty)
  await f.stop()
  const bound = await fixture(f.files, 64, { ...mockAgent(), owner: digest(other) })
  expect(await (await bound.post(home + 'state', {}, other)).json()).toEqual({
    ...empty,
    agent: 'available',
  })
  expect((await bound.post(home + 'inherit', {}, other)).status).toBe(200)
})

test('only an authenticated empty state POST can present a single binding ticket; live linked sessions are revoked on transfer', async () => {
  let authorized = digest(owner)
  const ticket = randomUUID()
  const pair = vi.fn((hash: string, candidate: string) => {
    if (candidate !== ticket) throw Error('Rejected ticket')
    authorized = hash
  })
  const f = await fixture(undefined, 64, {
    ...mockAgent(),
    get owner() {
      return authorized
    },
    pair,
  })
  function link(
    action: string,
    body: object = {},
    token: string = other,
    origin = f.base,
    proof = ticket,
  ) {
    return f.request(home + action, {
      method: 'POST',
      headers: {
        ...f.auth(token),
        origin,
        'content-type': 'application/json',
        'x-friday-link': proof,
      },
      body: JSON.stringify(body),
    })
  }
  expect((await link('state', { ticket })).status).toBe(400)
  expect((await link('state', {}, 'bad')).status).toBe(401)
  expect((await link('state', {}, other, 'https://foreign.invalid')).status).toBe(403)
  expect((await link('agents', { op: 'update', agent: friday })).status).toBe(200)
  expect((await link('inherit')).status).toBe(404)
  await new Promise<void>((resolve, reject) => {
    const req = httpRequest(
      f.base + home + 'state',
      {
        method: 'POST',
        headers: { ...f.auth(other), origin: f.base, 'content-type': 'application/json' },
      },
      (res) => {
        res.resume()
        res.on('end', resolve)
      },
    )
    req.setHeader('x-friday-link', [ticket, ticket])
    req.on('error', reject).end('{}')
  })
  expect(pair).not.toHaveBeenCalled()
  expect((await link('state', {}, other, f.base, randomUUID())).status).toBe(400)
  expect(await (await f.post(home + 'state', {}, other)).json()).toEqual(empty)
  const stopped = vi.fn()
  f.transport.mockImplementationOnce(
    (_url, init) =>
      new Promise((_, reject) =>
        init!.signal!.addEventListener('abort', () => {
          stopped()
          reject(Error('revoked'))
        }),
      ),
  )
  const live = await f.run()
  expect(await (await link('state')).json()).toEqual(linkedState)
  expect(pair).toHaveBeenLastCalledWith(digest(other), ticket)
  await vi.waitFor(() => expect(stopped).toHaveBeenCalledOnce())
  await live.body!.cancel().catch(() => undefined)
  expect((await f.info()).status).toBe(409)
  expect(await (await f.post(home + 'state')).json()).toEqual({ ...empty, ...heads() })
  expect((await f.send('default', 'new browser', other)).messages).toHaveLength(2)
})

test('a misconfigured Agent cannot expose a secret through public model metadata', async () => {
  const agent = mockAgent()
  for (const invalid of [
    { ...agent, model: agent.apiKey },
    { ...agent, baseURL: 'https://' + agent.apiKey + '@provider.invalid/v1' },
  ]) {
    const f = await fixture(undefined, 64, invalid)
    const response = await f.post(home + 'state')
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain(agent.apiKey)
    expect(await (await f.post(home + 'state', {}, other)).json()).toEqual(empty)
    expect(f.transport).not.toHaveBeenCalled()
  }
})

const primary = {
  id: 'default',
  name: 'Rowan',
  gender: 'nonbinary',
  persona: 'Design editor',
  memory: 'private-blue-memo',
  skills: ['edit'],
  mcp: ['dictionary'],
}
const peer = { ...friend, memory: 'private-amber-memo', skills: ['plan'], mcp: [] }
const catalog = {
  skills: [
    { id: 'edit', name: 'Editing', instructions: 'Prefer short words.' },
    { id: 'plan', name: 'Planning', instructions: 'Review the calendar.' },
  ],
  mcp: [
    {
      id: 'dictionary',
      name: 'Dictionary',
      url: 'https://tools.invalid/mcp',
      tool: 'define',
      fields: ['word'],
    },
  ],
}

test('primary and peer brains use isolated identities, memories and explicitly selected skills across restarts', async () => {
  const agent = mockAgent()
  const f = await fixture(undefined, 64, agent, { catalog })
  expect((await f.update(primary)).status).toBe(200)
  const state = await (await f.create(peer)).json()
  expect(state).toMatchObject({
    agents: [primary, peer],
    catalog: {
      skills: [
        { id: 'edit', name: 'Editing' },
        { id: 'plan', name: 'Planning' },
      ],
      mcp: [{ id: 'dictionary', name: 'Dictionary' }],
    },
  })
  expect(JSON.stringify(state)).not.toMatch(/tools.invalid|Prefer short words/)
  expect(await (await f.post(home + 'state', {}, other)).json()).toEqual(empty)
  expect((await f.create(peer, other)).status).toBe(400)
  expect((await f.update({ ...primary, id: randomUUID() })).status).toBe(400)
  for (const patch of [
    { memory: 'x'.repeat(4001) },
    { mcp: ['phantom'] },
    { skills: ['edit', 'edit'] },
    { skills: 'edit' },
    { mcp: [null] },
    { mcp: Array(13).fill('dictionary') },
  ])
    expect((await f.update({ ...peer, ...patch })).status).toBe(400)
  expect((await f.post(home + 'agents', {})).status).toBe(400)
  const persisted = await readFile(join(f.files.root, 'data', 'agent.db'))
  for (const note of [primary.memory, peer.memory]) expect(persisted.includes(note)).toBe(false)
  await f.stop()
  const next = await fixture(f.files, 64, agent, { catalog })
  expect(await (await next.post(home + 'state')).json()).toEqual(state)
  const a = await next.send('default', 'intro-primary')
  const b = await next.send(friend.id, 'intro-peer')
  expect(a.tools.map((t: any) => t.function.name)).toEqual(['mcp_dictionary', 'introspect'])
  expect(b.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual([
    'introspect',
  ])
  for (const [self, another, current, foreign] of [
    [a, b, primary, peer],
    [b, a, peer, primary],
  ] as const) {
    const system = self.messages[0].content
    for (const value of [
      current.name,
      current.gender,
      current.persona,
      current.memory,
      catalog.skills.find((s) => s.id === current.skills[0])!.instructions,
    ]) {
      expect(system).toContain(value)
      expect(another.messages[0].content).not.toContain(value)
    }
    expect(system).not.toContain(foreign.memory)
    expect(system).not.toContain('FridAI, a coding agent')
    expect(system).not.toContain('tools.invalid')
  }
  expect((await next.update({ ...primary, memory: 'revised' })).status).toBe(200)
  expect((await next.send()).messages).toHaveLength(2)
  expect((await next.send(friend.id)).messages[1].content).toBe('intro-peer')
  expect((await next.post(home + 'reset')).status).toBe(200)
  expect(await (await next.post(home + 'inherit')).json()).toMatchObject({
    agents: [{ ...primary, memory: 'revised' }, peer],
  })
  await next.stop()
  const removed = await fixture(f.files, 64, agent)
  const after = await removed.send()
  expect(after.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual([
    'introspect',
  ])
  expect(after.messages[0].content).not.toContain(catalog.skills[0]!.instructions)
  expect((await removed.send(friend.id)).messages[0].content).toContain(peer.memory)
})

function toolResponse(name: string, args: object) {
  return Response.json({
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          tool_calls: [
            {
              id: randomUUID(),
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 2 },
  })
}
const local = { exec: true, trust: false }
test('the paired desktop exposes real CLI tools only to its owner, isolated across identities', async () => {
  const binding = { owner: digest(owner) }
  const f = await fixture(undefined, 64, undefined, { binding, local })
  await f.save()
  await f.save(model, other)
  await f.create(friend)
  expect(await (await f.post(home + 'state')).json()).toMatchObject({ local })
  expect(await (await f.post(home + 'state', {}, other)).json()).not.toHaveProperty('local')
  expect(await (await f.info()).json()).toMatchObject({
    tools: ['fs.read', 'fs.write', 'sandbox.exec', 'introspect'],
  })
  expect(
    (await f.send('default', 'guest', other)).tools.map(
      (tool: { function: { name: string } }) => tool.function.name,
    ),
  ).toEqual(['introspect'])
  for (const [id, name, args, expected] of [
    ['default', 'fs_write', { path: 'a.txt', content: 'primary-only' }, 'written'],
    [friend.id, 'fs_read', { path: 'a.txt' }, 'NOT_FOUND'],
    ['default', 'fs_read', { path: 'a.txt' }, 'primary-only'],
    [friend.id, 'sandbox_exec', { command: 'pwd' }, friend.id],
  ] as const) {
    f.transport.mockResolvedValueOnce(toolResponse(name, args))
    const result = await f.send(id)
    expect(result.messages.at(-1).content).toContain(expected)
    expect(result.messages[0].content).toContain('sandbox_exec')
  }
  binding.owner = digest(other)
  expect(
    (await f.send()).tools.map((tool: { function: { name: string } }) => tool.function.name),
  ).toEqual(['introspect'])
  expect(
    (await f.send('default', 'transfer', other)).tools
      .map((tool: { function: { name: string } }) => tool.function.name)
      .sort(),
  ).toEqual(['fs_read', 'fs_write', 'introspect', 'sandbox_exec'])
})

test('sensitive writes request approval until explicitly trusted, and terminal access can be switched off', async () => {
  const files = await prepare()
  const root = files.root
  const agent = mockAgent()
  const options = { local: { workspace: root, trust: false, exec: false } }
  const f = await fixture(files, 64, agent, options)
  expect(await (await f.info()).json()).toMatchObject({
    tools: ['fs.read', 'fs.write', 'introspect'],
  })
  const write = () => toolResponse('fs_write', { path: 'package.json', content: '{}' })
  f.transport.mockResolvedValueOnce(write())
  const res = await f.run()
  const reader = res.body!.getReader()
  let out = ''
  while (!out.includes('"approval"')) {
    const part = await reader.read()
    if (part.done) break
    out += Buffer.from(part.value).toString()
  }
  const approval = out
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .find((event) => event.type === 'approval')
  expect(approval).toMatchObject({ name: 'fs.write' })
  expect(
    (await f.post('/local/default/v1/approve', { session, id: approval.id, allow: false })).status,
  ).toBe(200)
  while (!(await reader.read()).done) {}
  await expect(stat(join(root, 'package.json'))).rejects.toThrow()
  await f.stop()
  const trusted = await fixture(files, 64, agent, { local: { ...options.local, trust: true } })
  trusted.transport.mockResolvedValueOnce(write())
  await trusted.send()
  expect(await readFile(join(root, 'package.json'), 'utf8')).toBe('{}')
})

test('large Unicode profiles fit the declared bounds and symlinked automatic workspaces are refused', async () => {
  const f = await fixture(undefined, 64, mockAgent(), { local })
  const profiles = Array.from({ length: 20 }, () => ({
    ...friend,
    id: randomUUID(),
    memory: '界'.repeat(4000),
    persona: '好'.repeat(2000),
  }))
  for (const profile of profiles) expect((await f.create(profile)).status).toBe(200)
  expect(await (await f.post(home + 'state')).json()).toMatchObject({
    agents: [friday, ...profiles],
  })
  await symlink(f.files.root, join(f.files.root, 'data', 'workspaces'), 'dir')
  expect((await f.info()).status).toBe(503)
})

test('trusted local commands do not bypass separate approval for granted MCP actions', async () => {
  const mcpTransport = vi.fn<typeof fetch>(async (_url, init) => {
    const { id } = JSON.parse(String(init!.body))
    return Response.json({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: 'a glossary item' }] },
    })
  })
  const f = await fixture(undefined, 64, mockAgent(), {
    local: { ...local, trust: true },
    catalog,
    mcpTransport,
  })
  await f.update(primary)
  await f.create(peer)
  f.transport.mockResolvedValueOnce(toolResponse('mcp_dictionary', { word: 'sample' }))
  const reader = (await f.run()).body!.getReader()
  let out = ''
  while (!out.includes('"approval"')) {
    const part = await reader.read()
    if (part.done) break
    out += Buffer.from(part.value).toString()
  }
  const approval = out
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
    .find((e) => e.type === 'approval')
  expect(approval).toMatchObject({ name: 'mcp.dictionary', args: { word: 'sample' } })
  expect(mcpTransport).not.toHaveBeenCalled()
  const permit = { session, id: approval.id, allow: true }
  expect((await f.post('/local/' + peer.id + '/v1/approve', permit)).status).toBe(409)
  expect((await f.post('/local/default/v1/approve', permit)).status).toBe(200)
  for (;;) {
    const part = await reader.read()
    if (part.done) break
    out += Buffer.from(part.value).toString()
  }
  expect(out).toContain('a glossary item')
  expect(out).toContain('"done"')
  expect(mcpTransport).toHaveBeenCalledOnce()
  const [url, init] = mcpTransport.mock.calls[0]!
  expect(url).toBe(catalog.mcp[0]!.url)
  expect(JSON.stringify(init)).not.toContain(primary.memory)
  expect(new Headers(init!.headers).has('authorization')).toBe(false)
})

test.each([false, true])(
  'legacy encrypted profile migrates on the first load (custom Friday %s)',
  async (custom) => {
    const f = await fixture(undefined, 64, mockAgent(), { catalog, local })
    const path = join(f.files.directory, digest(owner) + '.bin')
    const nonce = randomBytes(12)
    const key = Buffer.from(hkdfSync('sha256', owner, 'Friday Chat', 'personal profile v1', 32))
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    const legacy = {
      model: custom ? model : null,
      detached: true,
      ...(custom && { primary }),
      friends: [peer, second],
    }
    const bytes = Buffer.concat([cipher.update(JSON.stringify(legacy), 'utf8'), cipher.final()])
    const original = Buffer.concat([nonce, cipher.getAuthTag(), bytes])
    await writeFile(path, original, { mode: 0o600 })
    const first = custom ? primary : friday
    const state = await (await f.post(home + 'state')).json()
    expect(state).toMatchObject({
      agents: [first, peer, second],
      model: custom ? publicModel : null,
      agent: 'available',
    })
    expect(state).not.toHaveProperty('primary')
    expect(state).not.toHaveProperty('friends')
    expect(await readFile(path + '.migrated')).toEqual(original)
    const updated = { ...second, name: 'New name' }
    expect((await f.update(updated)).status).toBe(200)
    expect(await readFile(path + '.migrated')).toEqual(original)
    expect(await (await f.post(home + 'state')).json()).toEqual({
      ...state,
      agents: [first, peer, updated],
    })
    if (custom) {
      const reply = await f.send(peer.id)
      expect(reply.messages[0].content).toContain(peer.memory)
      expect(new Headers(f.transport.mock.calls[0]![1]!.headers).get('authorization')).toBe(
        'Bearer ' + model.apiKey,
      )
    } else expect((await f.info(peer.id)).status).toBe(409)
  },
)

test('deleting Friday cancels only its own pending work and preserves all other Agent sessions', async () => {
  const f = await fixture(undefined, 64, mockAgent())
  await f.create(second)
  await f.send(second.id, 'keep this')
  const stopped = vi.fn()
  f.transport.mockImplementationOnce(
    (_url, init) =>
      new Promise((_, reject) => {
        init!.signal!.addEventListener('abort', () => {
          stopped()
          reject(Error('deleted'))
        })
      }),
  )
  const live = await f.run()
  expect((await f.remove('default')).status).toBe(200)
  await vi.waitFor(() => expect(stopped).toHaveBeenCalledOnce())
  await live.body!.cancel().catch(() => undefined)
  expect((await f.info()).status).toBe(404)
  expect((await f.send(second.id)).messages[1].content).toBe('keep this')
})

const historyPath = home + 'history'
const list = { op: 'list', agent: 'default' }
const read = { op: 'read', agent: 'default', session }
const forget = { ...read, op: 'delete' }
test('history is available after restart, replays only completed pairs, and isolates agents, owners and new sessions', async () => {
  const f = await fixture()
  await f.save()
  await f.create(friend)
  expect(await (await f.post(historyPath, list)).json()).toEqual({ items: [] })
  await f.send('default', 'remember this')
  await f.send(friend.id, 'a different topic')
  await f.stop()
  const g = await fixture(f.files)
  const state = await (await g.post(home + 'state')).json()
  expect(state.history.default).toMatchObject({ session, preview: 'remember this' })
  expect(state.history[friend.id].preview).toBe('a different topic')
  const items = await (await g.post(historyPath, list)).json()
  expect(items.items).toHaveLength(1)
  expect(items.items[0]).toMatchObject({
    session,
    title: 'remember this',
    preview: 'remember this',
  })
  expect((await g.post(historyPath, read, other)).status).toBe(404)
  expect((await g.post(historyPath, forget, other)).status).toBe(404)
  expect((await g.post(historyPath, { ...read, agent: second.id })).status).toBe(404)
  expect((await (await g.post(historyPath, { ...list, before: 1 })).json()).items).toEqual([])
  expect((await (await g.post(historyPath, { ...read, before: 1 })).json()).turns).toEqual([])
  const saved = await (await g.post(historyPath, read)).json()
  expect(saved.turns[0]).toMatchObject({
    message: 'remember this',
    thinking: false,
    parts: [{ type: 'text', text: 'hello' }],
  })
  expect(g.transport).not.toHaveBeenCalled()
  expect((await g.send('default', 'next')).messages.slice(1)).toEqual([
    { role: 'user', content: 'remember this' },
    { role: 'assistant', content: 'hello' },
    { role: 'user', content: 'next' },
  ])
  const nextSession = randomUUID()
  await (
    await g.post('/local/default/v1/run', { session: nextSession, message: 'a new thread' })
  ).text()
  expect(JSON.parse(String(g.transport.mock.calls.at(-1)![1]!.body)).messages).toHaveLength(2)
  expect((await (await g.post(historyPath, list)).json()).items.map((r: any) => r.session)).toEqual(
    [nextSession, session],
  )
  expect(await (await g.post(historyPath, forget)).json()).toEqual({ ok: true })
  expect((await g.post(historyPath, read)).status).toBe(404)
  expect((await g.send()).messages).toHaveLength(2)
  expect((await g.send(friend.id)).messages[1].content).toBe('a different topic')
  await g.remove(friend.id)
  await g.create(friend)
  expect((await g.post(historyPath, { ...read, agent: friend.id })).status).toBe(404)
})
test('history controls require an owned Agent, valid request fields, and an idle conversation for deletion', async () => {
  const f = await fixture()
  for (const input of [
    {},
    { ...list, op: 'drop' },
    { ...list, agent: 'x' },
    { ...list, session },
    { ...read, session: 1 },
    { ...list, before: -1 },
    { ...list, before: 1.9 },
    { ...list, before: 0 },
    { ...read, before: '10' },
    { ...forget, before: 1 },
    { ...list, owner },
  ])
    expect((await f.post(historyPath, input)).status).toBe(400)
  expect(f.transport).not.toHaveBeenCalled()
  await f.save()
  const aborted = vi.fn()
  f.transport.mockImplementationOnce(
    (_url, init) =>
      new Promise((_, reject) =>
        init!.signal!.addEventListener('abort', () => {
          aborted()
          reject(Error('aborted'))
        }),
      ),
  )
  const live = await f.run()
  expect((await f.post(historyPath, forget)).status).toBe(409)
  await live.body!.cancel()
  await vi.waitFor(() => expect(aborted).toHaveBeenCalledOnce())
  await vi.waitFor(async () =>
    expect((await (await f.post(historyPath, read)).json()).turns[0].error).toBe('INTERRUPTED'),
  )
  expect((await f.send()).messages).toHaveLength(2)
})
test('tool results survive restart without replaying approvals, commands or raw output as model context', async () => {
  const agent = mockAgent()
  const f = await fixture(undefined, 64, agent, { local })
  f.transport.mockResolvedValueOnce(
    toolResponse('fs_write', { path: 'saved.txt', content: 'private value' }),
  )
  await f.send('default', 'write a note')
  await f.stop()
  const g = await fixture(f.files, 64, agent, { local })
  const data = await (await g.post(historyPath, read)).json()
  expect(data.turns[0].parts).toContainEqual(
    expect.objectContaining({
      type: 'tool',
      status: 'done',
      name: 'fs.write',
      result: expect.stringContaining('written'),
    }),
  )
  const dir = join(f.files.root, 'data', 'workspaces', digest(owner), 'default')
  await writeFile(join(dir, 'saved.txt'), 'changed')
  const next = await g.send('default', 'read the conversation')
  expect(next.messages.slice(1)).toEqual([
    { role: 'user', content: 'write a note' },
    { role: 'assistant', content: 'hello' },
    { role: 'user', content: 'read the conversation' },
  ])
  expect(await readFile(join(dir, 'saved.txt'), 'utf8')).toBe('changed')
  expect(g.transport).toHaveBeenCalledTimes(1)
})

test('a profile change clears its prior model context even when reverted before the next run, leaving the transcript and notes intact', async () => {
  const f = await fixture()
  await f.save()
  const persona = { ...friday, memory: 'The project is named Friday.' }
  await f.update(persona)
  await f.send('default', 'old scope')
  await f.update({ ...persona, name: 'Different Agent' })
  await f.update(persona)
  expect((await f.send('default', 'after undo')).messages).toHaveLength(2)
  await f.post(home + 'reset')
  const history = await (await f.post(historyPath, read)).json()
  expect(history.turns.map((t: { message: string }) => t.message)).toEqual([
    'old scope',
    'after undo',
  ])
  expect((await (await f.post(home + 'state')).json()).agents).toEqual([persona])
})

test('saving identical grants and memory preserves a live turn even when the stored field order differs', async () => {
  const f = await fixture(undefined, 64, mockAgent(), { catalog })
  const item = { ...primary, id: 'default' }
  await f.update(item)
  let release!: (reply: Response) => void
  const stopped = vi.fn()
  f.transport.mockImplementationOnce(
    (_url, init) =>
      new Promise((resolve, reject) => {
        release = resolve
        init!.signal!.addEventListener('abort', () => {
          stopped()
          reject(Error('closed'))
        })
      }),
  )
  const live = await f.run()
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  expect((await f.update(item)).status).toBe(200)
  release(answer())
  expect(stopped).not.toHaveBeenCalled()
  expect(await live.text()).toContain('"done"')
  expect((await f.send()).messages).toHaveLength(4)
})

test('personal history and the encrypted relay must never share the same SQLite path or sidecars', async () => {
  const files = await prepare()
  for (const name of ['agent.db', 'AGENT.DB', 'agent.db-wal', 'agent.db-shm', 'agent.db-journal']) {
    await expect(
      startChat({ ...files.env, FRIDAY_DB: join(files.root, 'data', name) }, files.dist).then(
        async (host) => {
          await host.close()
        },
      ),
    ).rejects.toThrow('FRIDAY_PERSONAL')
  }
})
test('a failed listener releases the personal database alongside the relay', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const f = await fixture()
  const files = await prepare()
  const close = vi.spyOn(DatabaseSync.prototype, 'close')
  try {
    await expect(
      startChat(
        { ...files.env, PORT: new URL(f.base).port, FRIDAY_CHAT_ORIGIN: f.base },
        files.dist,
      ),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' })
    expect(close).toHaveBeenCalledTimes(2)
  } finally {
    close.mockRestore()
  }
})

test('personal SQLite handle closes when opening the relay path fails', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const files = await prepare()
  await mkdir(files.env.FRIDAY_DB, { recursive: true })
  const close = vi.spyOn(DatabaseSync.prototype, 'close')
  try {
    await expect(startChat(files.env, files.dist)).rejects.toThrow()
    expect(close).toHaveBeenCalledTimes(1)
  } finally {
    close.mockRestore()
  }
})

const memoryPath = home + 'memory'
const queryMemory = { op: 'list', agent: 'default' }
test('personal automemory learns only from completed user statements and recalls them on the next turn without a second request', async () => {
  const f = await fixture()
  await f.save()
  await f.create(friend)
  const profile = { ...friday, memory: 'Manual pinned note' }
  await f.update(profile)
  const facts = async () => (await (await f.post(memoryPath, queryMemory)).json()).items
  expect(await facts()).toEqual([])
  f.transport.mockResolvedValueOnce(answer('我叫小高。我住在苏州。'))
  await f.send('default', '我叫李四，我喜欢冰美式。')
  const list = await facts()
  expect(list).toHaveLength(2)
  expect(JSON.stringify(list)).toContain('冰美式')
  expect(JSON.stringify(list)).not.toContain('小高')
  expect(f.transport).toHaveBeenCalledTimes(1)
  const body = await f.send('default', '以后请叫我小树。')
  expect(body.messages).toHaveLength(5)
  expect(body.messages[0].content).not.toContain('李四')
  expect(body.messages.at(-2).content).toContain('李四')
  expect(body.messages[0].content).toContain(profile.memory)
  expect(JSON.stringify(await facts())).not.toContain('李四')
  expect((await f.send(friend.id)).messages[0].content).not.toContain('冰美式')
  expect((await (await f.post(memoryPath, queryMemory, other)).json()).items).toEqual([])
  f.transport.mockResolvedValueOnce(new Response('', { status: 500 }))
  await (await f.run('default', '我叫失败样例')).text()
  expect(JSON.stringify(await facts())).not.toContain('失败样例')
  await f.post(historyPath, forget)
  await f.stop()
  const db = await readFile(join(f.files.root, 'data', 'agent.db'))
  for (const value of ['冰美式', '李四', '小树', profile.memory])
    expect(db.includes(value)).toBe(false)
  const g = await fixture(f.files)
  const restarted = await g.send()
  expect(restarted.messages).toHaveLength(3)
  expect(restarted.messages.at(-2).content).toContain('小树')
  expect(restarted.messages.at(-2).content).not.toContain('李四')
  const id = list.find((item: { text: string }) => item.text.includes('冰美式')).id
  expect((await g.post(memoryPath, { ...queryMemory, op: 'forget', id }, other)).status).toBe(404)
  const removed = await (await g.post(memoryPath, { ...queryMemory, op: 'forget', id })).json()
  expect(removed.items).toHaveLength(1)
  const fresh = await g.send()
  expect(fresh.messages.at(-2).content).not.toContain('冰美式')
  expect(fresh.messages.at(-2).content).toContain('小树')
  expect(await (await g.post(memoryPath, { ...queryMemory, op: 'clear' })).json()).toEqual({
    items: [],
  })
  const clear = await g.send()
  expect(clear.messages[0].content).not.toContain('小树')
  expect(clear.messages[0].content).toContain(profile.memory)
  expect((await (await g.post(historyPath, read)).json()).turns).toHaveLength(3)
  expect(g.transport).toHaveBeenCalledTimes(3)
})

test('personal automemory can be paused without deleting notes and access is scoped to valid operations', async () => {
  const f = await fixture()
  await f.save()
  for (const input of [
    {},
    { ...queryMemory, op: 'update' },
    { ...queryMemory, agent: 'bad' },
    { ...queryMemory, id: randomUUID() },
    { ...queryMemory, op: 'forget', id: 'x' },
    { ...queryMemory, op: 'clear', other },
  ]) {
    expect((await f.post(memoryPath, input)).status).toBe(400)
  }
  expect((await f.post(memoryPath, { ...queryMemory, agent: friend.id })).status).toBe(404)
  for (const input of [{ autoMemory: 42 }, { modelMemory: 'true' }])
    expect((await f.update({ ...friday, ...input })).status).toBe(400)
  await f.create(friend)
  await f.send(friend.id, 'My name is Blair')
  const initial = { ...friend, autoMemory: false, modelMemory: true }
  expect((await f.update(initial)).status).toBe(200)
  const paused = await f.send(friend.id, 'My name is Anna')
  expect(paused.messages[0].content).not.toContain('Blair')
  await f.update({ ...initial, autoMemory: true })
  const active = await f.send(friend.id, 'Do you remember?')
  expect(active.messages.at(-2).content).toContain('Blair')
  expect(active.messages.at(-2).content).not.toContain('Anna')
  await f.send(friend.id, '请忘记我的名字')
  expect((await f.send(friend.id)).messages[0].content).not.toContain('Blair')
  await f.send(friend.id, '我叫小溪')
  await f.remove(friend.id)
  await f.create(friend)
  expect((await f.send(friend.id)).messages[0].content).not.toContain('小溪')
  expect(f.transport).toHaveBeenCalledTimes(7)
})

test('model assistance is opt-in, isolated from private context, and never blocks the answer', async () => {
  const f = await fixture(undefined, 64, mockAgent(), { local })
  const note = 'private note here'
  const sentence = '我每逢周六早上都会练习古典吉他'
  await f.update({ ...friday, memory: note })
  await f.send('default', sentence)
  expect(f.transport).toHaveBeenCalledTimes(1)
  await f.update({ ...friday, memory: note, modelMemory: true })
  await f.send('default', 'prior prompt')
  await f.send('default', '我通常会有一个密码 password12345')
  await f.send('default', '我叫小林')
  expect(f.transport).toHaveBeenCalledTimes(4)
  let finish!: (result: Response) => void
  f.transport.mockResolvedValueOnce(answer('temporary answer')).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await f.send('default', sentence)
  await vi.waitFor(() => expect(f.transport).toHaveBeenCalledTimes(6))
  const body = JSON.parse(f.transport.mock.calls.at(-1)![1]!.body as string)
  expect(body.tools).toBeUndefined()
  expect(body.messages).toHaveLength(2)
  expect(body.messages.at(-1).content).toContain(sentence)
  for (const marker of [note, '小林', 'prior prompt', 'temporary answer'])
    expect(JSON.stringify(body)).not.toContain(marker)
  finish(answer(JSON.stringify({ key: 'hobby', text: '练习古典吉他' })))
  const list = async () => JSON.stringify(await (await f.post(memoryPath, queryMemory)).json())
  await vi.waitFor(async () => expect(await list()).toContain('练习古典吉他'))
  expect((await f.send()).messages.at(-2).content).toContain('练习古典吉他')
  f.transport.mockResolvedValueOnce(answer()).mockResolvedValueOnce(answer('{}'))
  await f.send('default', sentence)
  await vi.waitFor(() => expect(f.transport).toHaveBeenCalledTimes(9))
  expect(await list()).toContain('练习古典吉他')
})

test.each(['clear', 'delete', 'disconnect', 'disable', 'shutdown'])(
  'pending memory analysis cannot resurrect facts after %s',
  async (op) => {
    const f = await fixture()
    await f.save()
    await f.update({ ...friday, modelMemory: true })
    let signal!: AbortSignal
    f.transport.mockResolvedValueOnce(answer()).mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          signal = init!.signal!
          signal.addEventListener('abort', () => reject(Error('cancelled')))
        }),
    )
    await f.send('default', '我每周都会去操场打两次篮球')
    await vi.waitFor(() => expect(signal).toBeDefined())
    if (op === 'clear') await f.post(memoryPath, { ...queryMemory, op: 'clear' })
    if (op === 'delete') await f.remove(friday.id)
    if (op === 'disable') await f.update({ ...friday, modelMemory: false })
    if (op === 'disconnect') await f.post(home + 'reset')
    if (op === 'shutdown') await f.stop()
    expect(signal.aborted).toBe(true)
  },
)

test('Being survives chat restart and profile edits, isolates browsers and resets only the deleted Agent', async () => {
  const files = await prepare()
  const f = await fixture(files)
  await f.save()
  await f.save(model, other)
  await f.create(friend)
  const inspect = async (service: typeof f, id: string, token = owner) => {
    service.transport.mockResolvedValueOnce(toolResponse('introspect', {}))
    const result = await service.send(id, 'How are you?', token)
    expect(result.messages[0].content).not.toMatch(/Psyche|pleasure|strategy|fatigue|reward/i)
    expect(result.messages.at(-1).role).toBe('tool')
    return result.messages.at(-1).content
  }
  expect(await inspect(f, friend.id)).toBe('Calm and steady. Well rested.')
  expect(await inspect(f, 'default')).toBe('Calm and steady. Well rested.')
  expect(await inspect(f, 'default', other)).toBe('Calm and steady. Well rested.')
  const archive = await (await f.post(historyPath, { ...read, agent: friend.id })).json()
  expect(archive.turns[0].parts[0]).toMatchObject({
    type: 'tool',
    name: 'introspect',
    args: {},
    result: 'Calm and steady. Well rested.',
  })
  await f.stop()
  const g = await fixture(files)
  await g.update({ ...friend, name: 'New name' })
  expect(await inspect(g, friend.id)).toBe('Content. Well rested.')
  expect(await inspect(g, 'default')).toBe('Content. Well rested.')
  await g.remove(friend.id)
  await g.create(friend)
  expect(await inspect(g, friend.id)).toBe('Calm and steady. Well rested.')
  expect(g.transport).toHaveBeenCalledTimes(6)
  await g.stop()
  const bytes = await readFile(join(files.root, 'data', 'agent.db'))
  for (const s of ['Calm and steady', 'Content. Well rested.', 'delivered', 'strategy'])
    expect(bytes.includes(s)).toBe(false)
})
test('a failed exchange affects Being across sessions without carrying the failed text', async () => {
  const f = await fixture()
  await f.save()
  f.transport.mockResolvedValueOnce(new Response('', { status: 503 }))
  await (await f.run('default', 'private failure')).text()
  f.transport.mockResolvedValueOnce(toolResponse('introspect', {}))
  const result = await f.post('/local/default/v1/run', {
    session: randomUUID(),
    message: 'How are you?',
  })
  const events = await result.text()
  expect(events).toContain('Uneasy. Well rested.')
  expect(events).not.toContain('approval')
  expect(String(f.transport.mock.calls.at(-1)![1]!.body)).not.toContain('private failure')
})
