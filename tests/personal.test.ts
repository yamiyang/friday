import { DatabaseSync } from 'node:sqlite'
import { openBeing } from '@kinyo/being'
import { createHash, randomBytes, randomUUID, webcrypto } from 'node:crypto'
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
import { dirname, join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { startChat } from '../server/host'
import { openAgentStore } from '../server/agent-store'
import { createImages, ORPHAN_AGE_MS } from '../server/images'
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
/** What the plugin shows about a Being in one conversation. */
async function being(
  f: { post: (path: string, body: unknown) => Promise<Response> },
  id = 'default',
) {
  const { boards } = await (await f.post(home + 'boards', { agent: id, session })).json()
  expect(boards[1]).toMatchObject({ agent: id, session })
  return boards[1].board.data.being
}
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
    beingHome: files.root,
    binding: agent ?? { owner: digest(owner) },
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
  expect(await (await f.post(home + 'state', {}, other)).json()).toEqual({ error: 'UNPAIRED' })
  expect((await f.info('default', other)).status).toBe(403)
  await f.stop()
  const restarted = await fixture(f.files)
  expect(await (await restarted.post(home + 'state')).json()).toEqual(expected)
  expect(await (await restarted.info(friend.id)).json()).toEqual({
    name: friend.name,
    model: model.model,
    tools: [
      'fs.write',
      'fs.read',
      'sandbox.exec',
      'memory.read',
      'memory.remember',
      'introspect',
      'session.list',
      'session.read',
    ],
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
  expect((await f.remove(friend.id)).status).toBe(400)
  expect((await f.update(friend)).status).toBe(400)
  for (const key of ['skills', 'mcp', 'memory', 'autoMemory', 'modelMemory'])
    expect((await f.create({ ...second, [key]: true })).status).toBe(400)
  expect((await f.create({ ...second, name: friend.name })).status).toBe(400)
  expect((await (await f.post(home + 'state')).json()).agents).toEqual([friday, friend])
})
test('concurrent creations preserve both and never share context', async () => {
  const f = await fixture()
  await Promise.all([f.save(), f.create(friend), f.create(second)])
  await f.send(friend.id, 'for ivy')
  const other = await f.send(second.id, 'for alex')
  expect(JSON.stringify(other)).not.toContain('for ivy')
  expect(JSON.stringify(other)).toContain('Alex')
  expect(JSON.stringify(await f.send(friend.id, 'again'))).toContain('for ivy')
})
test('the least recently used idle agent is evicted while an active stream retains its slot', async () => {
  const { save, create, send, info, transport, run } = await fixture(undefined, 1)
  await save()
  await create(friend)
  await send()
  await send(friend.id)
  // Being keeps the conversation, so an evicted connection continues where it stopped.
  expect((await send('default', 'again')).messages[1].content).toBe('test')
  let finish!: (response: Response) => void
  let stopped = false
  transport.mockImplementationOnce(
    (_url, init) =>
      new Promise((resolve) => {
        init!.signal!.addEventListener('abort', () => {
          stopped = true
        })
        finish = resolve
      }),
  )
  const live = await run()
  expect((await info(friend.id)).status).toBe(429)
  await live.body!.cancel()
  // Losing the connection does not end the turn or free its slot.
  expect((await info(friend.id)).status).toBe(429)
  expect(stopped).toBe(false)
  finish(answer())
  await vi.waitFor(async () => expect((await info(friend.id)).status).toBe(200))
})

test('a closed run connection keeps the turn running and a new connection follows it', async () => {
  const f = await fixture()
  await f.save()
  let finish!: (response: Response) => void
  let signal!: AbortSignal
  f.transport.mockImplementationOnce((_url, init) => {
    signal = init!.signal!
    return new Promise((resolve) => {
      finish = resolve
    })
  })
  const live = await f.run('default', 'still running')
  await live.body!.cancel()
  const page = await (await f.post(historyPath, { agent: 'default', op: 'read', session })).json()
  expect(page.messages).toMatchObject([
    { content: 'still running', id: page.active.userId },
    { id: page.active.messageId, turnId: page.active.turnId, status: 'running', content: '' },
  ])
  expect(signal.aborted).toBe(false)
  const attached = await f.post('/local/default/v1/attach', { session })
  expect(attached.status).toBe(200)
  expect(await (await f.post('/local/default/v1/stop', { session: randomUUID() })).json()).toEqual({
    ok: true,
  })
  finish(answer('finished after refresh'))
  const followed = await attached.text()
  expect(followed).toContain('"type":"done"')
  await vi.waitFor(async () => {
    const saved = await (
      await f.post(historyPath, { agent: 'default', op: 'read', session })
    ).json()
    expect(saved.messages).toMatchObject([
      page.messages[0],
      { id: page.active.messageId, status: 'completed', content: 'finished after refresh' },
    ])
  })
  expect(signal.aborted).toBe(false)
  expect((await f.post('/local/default/v1/attach', { session })).status).toBe(404)
  for (const path of ['attach', 'stop']) {
    expect((await f.post('/local/default/v1/' + path, {})).status).toBe(400)
    expect((await f.post('/local/default/v1/' + path, { session: 'wrong' })).status).toBe(400)
    expect((await f.post('/local/default/v1/' + path, { session, extra: true })).status).toBe(400)
  }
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

test('reads a paired Being composer status without calling a model', async () => {
  const f = await fixture()
  const path = home + 'composer'
  expect((await f.post(path, { agent: 'default' }, other)).status).toBe(403)
  expect((await f.post(path, { agent: 'default', session: 'invalid' })).status).toBe(400)
  expect((await f.post(path, { agent: randomUUID() })).status).toBe(404)
  const before = await (await f.post(path, { agent: 'default', session })).json()
  expect(before.bodies).toContainEqual(expect.objectContaining({ type: 'local' }))
  expect(before.context).toBeUndefined()
  expect(f.transport).not.toHaveBeenCalled()
  await f.save()
  await f.send()
  await f.send()
  const count = f.transport.mock.calls.length
  const after = await (await f.post(path, { agent: 'default', session })).json()
  expect(after.context.used).toBeGreaterThan(0)
  expect(after.context.limit).toBeGreaterThanOrEqual(after.context.used)
  expect(['low', 'medium', 'high']).toContain(after.effort)
  expect((await (await f.post(path, { agent: 'default' })).json()).context).toBeUndefined()
  const file = bodyFile(f.files.root, friday.name)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, 'invalid policy')
  const damaged = await (await f.post(path, { agent: 'default' })).json()
  expect(damaged.bodies).toContainEqual({
    name: 'local',
    type: 'local',
    active: false,
    available: true,
    relationship: null,
  })
  expect(f.transport).toHaveBeenCalledTimes(count)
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
    tools: [
      'fs.write',
      'fs.read',
      'sandbox.exec',
      'memory.read',
      'memory.remember',
      'introspect',
      'session.list',
      'session.read',
    ],
  })
  expect(await (await f.post(home + 'state', {}, other)).json()).toEqual({ error: 'UNPAIRED' })
  expect((await f.info('default', other)).status).toBe(403)
  expect((await f.post(home + 'inherit', {}, other)).status).toBe(403)
  expect((await f.save(inherited, other)).status).toBe(403)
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
    'fs_write',
    'fs_read',
    'sandbox_exec',
    'memory_read',
    'memory_remember',
    'introspect',
    'session_list',
    'session_read',
  ])
  const [url, init] = f.transport.mock.calls[0]!
  expect(url).toBe(inherited.baseURL + '/chat/completions')
  expect(new Headers(init!.headers).get('authorization')).toBe('Bearer ' + agent.apiKey)
  expect(String(init!.body)).not.toContain(agent.apiKey)
  expect(await (await f.post(home + 'inherit')).json()).toEqual({
    ...linkedState,
    ...heads('hello', friend.id),
    agents: [friday, friend],
  })
  expect((await f.send(friend.id)).messages[1].content).toBe('first')
  await f.stop()
  const unlinked = await fixture(f.files)
  expect(await (await unlinked.post(home + 'state')).json()).toEqual({
    ...heads('hello', friend.id),
    model: null,
    agents: [friday, friend],
  })
  expect((await unlinked.info(friend.id)).status).toBe(409)
  expect((await unlinked.save(inherited)).status).toBe(400)
  expect((await unlinked.post(home + 'inherit')).status).toBe(404)
})

test('manual override, reset and reconnect keep a separate key and replace obsolete connections', async () => {
  const agent = mockAgent()
  const f = await fixture(undefined, 64, agent)
  await f.send('default', 'inherited')
  const custom = { ...inherited, apiKey: randomUUID() }
  expect(await (await f.save(custom)).json()).toEqual({
    ...linkedState,
    ...heads('hello'),
    agent: 'available',
  })
  expect((await f.send('default', 'custom')).messages[1].content).toBe('inherited')
  expect(new Headers(f.transport.mock.calls.at(-1)![1]!.headers).get('authorization')).toBe(
    'Bearer ' + custom.apiKey,
  )
  expect((await f.save(inherited)).status).toBe(200)
  expect((await f.send()).messages[3].content).toBe('custom')
  expect((await f.post(home + 'inherit', { unexpected: true })).status).toBe(400)
  expect(await (await f.post(home + 'inherit')).json()).toEqual({
    ...linkedState,
    ...heads('hello'),
  })
  expect((await f.send()).messages[1].content).toBe('inherited')
  expect(new Headers(f.transport.mock.calls.at(-1)![1]!.headers).get('authorization')).toBe(
    'Bearer ' + agent.apiKey,
  )
  expect(await (await f.post(home + 'reset')).json()).toEqual({
    ...empty,
    ...heads('hello'),
    agent: 'available',
  })
  expect((await f.info()).status).toBe(409)
  expect(await (await f.post(home + 'inherit')).json()).toEqual({
    ...linkedState,
    ...heads('hello'),
  })
  expect((await f.send()).messages[1].content).toBe('inherited')
  await f.post(home + 'reset')
  await f.stop()
  const restarted = await fixture(f.files, 64, agent)
  expect(await (await restarted.post(home + 'state')).json()).toEqual({
    ...empty,
    ...heads('hello'),
    agent: 'available',
  })
  expect((await restarted.save(inherited)).status).toBe(400)
  expect((await restarted.run()).status).toBe(409)
  expect(await (await restarted.post(home + 'inherit')).json()).toEqual({
    ...linkedState,
    ...heads('hello'),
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
  expect(await (await f.post(home + 'reset', {}, other)).json()).toEqual({ error: 'UNPAIRED' })
  await f.stop()
  const bound = await fixture(f.files, 64, { ...mockAgent(), owner: digest(other) })
  expect(await (await bound.post(home + 'state', {}, other)).json()).toEqual(linkedState)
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
  expect((await link('agents', { op: 'update', agent: friday })).status).toBe(403)
  expect((await link('inherit')).status).toBe(403)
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
  expect(await (await f.post(home + 'state', {}, other)).json()).toEqual({ error: 'UNPAIRED' })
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
  expect((await f.info()).status).toBe(403)
  expect((await f.post(home + 'state')).status).toBe(403)
  const { messages } = await f.send('default', 'new browser', other)
  expect(messages.at(-1)).toEqual({ role: 'user', content: 'new browser' })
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
    expect(await (await f.post(home + 'state', {}, other)).json()).toEqual({ error: 'UNPAIRED' })
    expect(f.transport).not.toHaveBeenCalled()
  }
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
const historyPath = home + 'history'
const list = { op: 'list', agent: 'default' }
const read = { op: 'read', agent: 'default', session }
const forget = { ...read, op: 'delete' }
test('history and the native conversation survive a restart, end together, and isolate agents, owners and new sessions', async () => {
  const f = await fixture()
  await f.save()
  await f.create(friend)
  expect(await (await f.post(historyPath, list)).json()).toEqual({ items: [] })
  await f.send('default', 'remember this')
  await f.send(friend.id, 'a different topic')
  await f.stop()
  const g = await fixture(f.files)
  const state = await (await g.post(home + 'state')).json()
  expect(state.history.default).toMatchObject({ session, preview: 'hello' })
  expect(state.history[friend.id].preview).toBe('hello')
  const items = await (await g.post(historyPath, list)).json()
  expect(items.items).toHaveLength(1)
  expect(items.items[0]).toMatchObject({
    session,
    title: 'remember this',
    preview: 'hello',
  })
  expect((await g.post(historyPath, read, other)).status).toBe(403)
  expect((await g.post(historyPath, forget, other)).status).toBe(403)
  expect((await g.post(historyPath, { ...read, agent: second.id })).status).toBe(404)
  expect((await (await g.post(historyPath, { ...list, before: 1 })).json()).items).toEqual([])
  expect((await (await g.post(historyPath, { ...read, before: 1 })).json()).messages).toEqual([])
  const saved = await (await g.post(historyPath, read)).json()
  expect(saved.messages).toMatchObject([
    { content: 'remember this' },
    { content: 'hello', status: 'completed' },
  ])
  expect(g.transport).not.toHaveBeenCalled()
  expect((await g.send('default', 'next')).messages[1].content).toBe('remember this')
  const nextSession = randomUUID()
  await (
    await g.post('/local/default/v1/run', { session: nextSession, message: 'a new thread' })
  ).text()
  expect(JSON.parse(String(g.transport.mock.calls.at(-1)![1]!.body)).messages).toHaveLength(3)
  expect((await (await g.post(historyPath, list)).json()).items.map((r: any) => r.session)).toEqual(
    [nextSession, session],
  )
  expect(await (await g.post(historyPath, forget)).json()).toEqual({ ok: true })
  expect((await g.post(historyPath, read)).status).toBe(404)
  expect((await g.post(historyPath, forget)).status).toBe(404)
  expect((await g.send()).messages).toHaveLength(3)
  const kept = JSON.stringify((await g.send(friend.id)).messages)
  expect(kept).toContain('a different topic')
  expect(kept).not.toContain('a new thread')
  expect((await g.post(historyPath, { ...read, agent: friend.id })).status).toBe(200)
  const db = new DatabaseSync(join(g.files.root, 'data', 'agent.db'), { readOnly: true })
  try {
    expect(
      db.prepare("SELECT name FROM sqlite_schema WHERE name='summaries'").get(),
    ).toBeUndefined()
  } finally {
    db.close()
  }
})
test('deleting a conversation erases the native record even when no connection is open', async () => {
  const f = await fixture()
  await f.save()
  await f.send('default', 'erase me')
  await f.stop()
  const g = await fixture(f.files)
  await g.post(home + 'state')
  const db = new DatabaseSync(join(g.files.root, '.friday', 'being', 'memory.sqlite'))
  const stored = () => db.prepare("SELECT 1 FROM message_v1 WHERE content='erase me'").all().length
  try {
    expect(stored()).toBe(1)
    // A native failure keeps the visible transcript, so the owner can retry.
    db.exec(
      "CREATE TRIGGER keep BEFORE DELETE ON window_v1 BEGIN SELECT RAISE(ABORT,'locked'); END",
    )
    expect((await g.post(historyPath, forget)).status).toBe(503)
    expect((await g.post(historyPath, read)).status).toBe(200)
    expect(stored()).toBe(1)
    db.exec('DROP TRIGGER keep')
    expect(await (await g.post(historyPath, forget)).json()).toEqual({ ok: true })
    expect((await g.post(historyPath, read)).status).toBe(404)
    expect(stored()).toBe(0)
  } finally {
    db.close()
  }
  expect((await g.send('default', 'fresh')).messages).toHaveLength(3)
})
test('a long conversation is condensed in the background without a blocking notice', async () => {
  const f = await fixture(undefined, 64, undefined, { env: { FRIDAY_BEING_CONTEXT: '12000' } })
  await f.save()
  const notes: string[] = []
  const main = (init?: RequestInit) => {
    const { messages } = JSON.parse(String(init!.body))
    return !messages[0].content.startsWith('Condense the supplied messages')
  }
  f.transport.mockImplementation(async (_url, init) => {
    const { messages } = JSON.parse(String(init!.body))
    const note = !main(init)
    if (note) notes.push(messages.at(-1).content)
    return answer(note ? 'Handover note' : 'x'.repeat(2500))
  })
  const streams: string[] = []
  for (const text of ['first topic', 'second', 'third', 'fourth'])
    streams.push(await (await f.run('default', text)).text())
  await vi.waitFor(() => expect(notes.length).toBeGreaterThan(0))
  streams.push(await (await f.run('default', 'fifth')).text())
  for (const stream of streams) expect(stream).toContain('"type":"done"')
  const notice = 'This conversation is long. Condensing older content…'
  expect(streams.join('')).not.toContain(JSON.stringify({ type: 'system', text: notice }))
  expect(notes[0]).toContain('first topic')
  expect(streams.join('')).not.toContain('Handover note')
  const lastMain = [...f.transport.mock.calls].reverse().find(([, init]) => main(init))!
  expect(String(lastMain[1]!.body)).toContain('Handover note')
  const saved = await (await f.post(historyPath, read)).json()
  expect(saved.messages).toHaveLength(10)
  expect(JSON.stringify(saved)).not.toContain(notice)
  expect(JSON.stringify(saved)).not.toContain('Handover note')
  // The summary is model context, never a message shown to the reader.
  expect(String(lastMain[1]!.body)).not.toContain(notice)
})
test('trace queries are scoped, paged and removed with a session', async () => {
  const f = await fixture()
  await f.save()
  await f.send()
  const { messages } = await (await f.post(historyPath, read)).json()
  const request = { agent: 'default', session, turnId: messages[1].turnId, after: 0 }
  const trace = home + 'trace'
  const response = await f.post(trace, request)
  expect(response.status).toBe(200)
  expect((await response.json()).items.at(-1)).toMatchObject({ title: '执行完成' })
  for (const bad of [
    { unknown: true },
    { agent: 42 },
    { session: 1 },
    { turnId: 'x' },
    { after: 0.2 },
    { after: -1 },
  ])
    expect((await f.post(trace, { ...request, ...bad })).status).toBe(400)
  for (const bad of [{ agent: second.id }, { session: randomUUID() }, { turnId: randomUUID() }])
    expect((await f.post(trace, { ...request, ...bad })).status).toBe(404)
  expect((await f.post(trace, request, other)).status).toBe(403)
  await f.post(historyPath, forget)
  expect((await f.post(trace, request)).status).toBe(404)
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
  expect(
    (await f.post('/local/default/v1/run', { message: 'hello', session: randomUUID() })).status,
  ).toBe(409)
  expect((await being(f)).budget.pending).toBe(true)
  expect(await (await f.post('/local/default/v1/stop', { session })).json()).toEqual({ ok: true })
  await live.body!.cancel()
  await vi.waitFor(() => expect(aborted).toHaveBeenCalledOnce())
  await vi.waitFor(async () =>
    expect((await (await f.post(historyPath, read)).json()).messages[1].error).toBe('STOP'),
  )
  // The next message can continue from the interrupted one.
  const { messages } = await f.send()
  expect(messages).toHaveLength(5)
  expect(messages[2].content).toContain(
    'This turn stopped before an answer. Reason: The turn was cancelled.',
  )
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

test('a failed exchange affects Being across sessions without carrying the failed text', async () => {
  const f = await fixture()
  await f.save()
  f.transport.mockResolvedValueOnce(new Response('', { status: 401 }))
  await (await f.run('default', 'private failure')).text()
  f.transport.mockResolvedValueOnce(toolResponse('introspect', {}))
  const result = await f.post('/local/default/v1/run', {
    session: randomUUID(),
    message: 'How are you?',
  })
  const events = await result.text()
  expect(events).not.toContain('Uneasy.')
  expect(String(f.transport.mock.calls.at(-1)![1]!.body)).toContain('Uneasy.')
  expect(
    f.transport.mock.calls.map(([, i]) => JSON.parse(String(i!.body)).reasoning_effort),
  ).toEqual(['medium', 'high', 'high'])
  expect(events).not.toContain('approval')
  expect(String(f.transport.mock.calls.at(-1)![1]!.body)).not.toContain('private failure')
})

test('a failed turn remains in the conversation after the next message', async () => {
  const f = await fixture()
  await f.save()
  f.transport.mockResolvedValueOnce(new Response('', { status: 401 }))
  await (await f.run('default', 'failed request')).text()
  const page = await (
    await f.post(home + 'history', { agent: 'default', op: 'read', session })
  ).json()
  expect(page.messages).toMatchObject([
    { content: 'failed request' },
    { error: 'PROVIDER_AUTH' },
  ])
  f.transport.mockResolvedValueOnce(answer('continued'))
  const body = await f.send('default', '继续')
  const next = await (
    await f.post(home + 'history', { agent: 'default', op: 'read', session })
  ).json()
  expect(next.messages).toMatchObject([
    { content: 'failed request' },
    { error: 'PROVIDER_AUTH' },
    { content: '继续' },
    { content: 'continued' },
  ])
  expect(JSON.stringify(body)).toContain('failed request')
})

test('a transport failure turn remains in the conversation after the next message', async () => {
  const f = await fixture()
  await f.save()
  f.transport
    .mockRejectedValueOnce(new Error('network'))
    .mockRejectedValueOnce(new Error('network'))
    .mockRejectedValueOnce(new Error('network'))
  const failed = await (await f.run('default', 'failed transport')).text()
  expect(failed).toContain('PROVIDER_NETWORK')
  f.transport.mockResolvedValueOnce(answer('continued'))
  const body = await f.send('default', '继续')
  expect(JSON.stringify(body)).toContain('failed transport')
  expect(JSON.stringify(body)).toContain('This turn stopped before an answer')
  const next = await (
    await f.post(home + 'history', { agent: 'default', op: 'read', session })
  ).json()
  expect(next.messages).toMatchObject([
    { content: 'failed transport' },
    { error: 'PROVIDER_NETWORK' },
    { content: '继续' },
    { content: 'continued' },
  ])
})

test('a timed out turn remains in the conversation after the next message', async () => {
  const f = await fixture(undefined, 64, { ...mockAgent(), timeoutMs: 50 })
  f.transport.mockImplementation(
    (_url, init) =>
      new Promise((_, reject) =>
        init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))),
      ),
  )
  const failed = await (await f.run('default', 'failed timeout')).text()
  expect(failed).toContain('PROVIDER_TIMEOUT')
  f.transport.mockResolvedValueOnce(answer('continued'))
  const body = await f.send('default', '继续')
  expect(JSON.stringify(body)).toContain('failed timeout')
  expect(JSON.stringify(body)).toContain('This turn stopped before an answer')
  const next = await (
    await f.post(home + 'history', { agent: 'default', op: 'read', session })
  ).json()
  expect(next.messages).toMatchObject([
    { content: 'failed timeout' },
    { error: 'PROVIDER_TIMEOUT' },
    { content: '继续' },
    { content: 'continued' },
  ])
})

test('a malformed response is retried without a synthetic user turn or terminal error', async () => {
  const f = await fixture()
  await f.save()
  f.transport
    .mockResolvedValueOnce(new Response('unreadable', { status: 200 }))
    .mockResolvedValueOnce(answer('recovered'))
  const text = await (await f.run('default', 'long task')).text()
  expect(f.transport).toHaveBeenCalledTimes(2)
  expect(text).toContain('"type":"done"')
  expect(text).toContain('recovered')
  expect(text).not.toContain('PROVIDER_RESPONSE')
  const retried = JSON.parse(String(f.transport.mock.calls[1]![1]!.body))
  const userTexts = retried.messages
    .filter((m: { role: string; content: string }) => m.role === 'user')
    .map((m: { content: string }) => m.content)
    .filter((content: string) => !content.startsWith('Reference data only.'))
  expect(userTexts).toEqual(['long task'])
  const saved = await (await f.post(historyPath, { agent: 'default', op: 'read', session })).json()
  expect(saved.messages).toMatchObject([
    { content: 'long task' },
    { content: 'recovered', status: 'completed' },
  ])
  expect(saved.messages).toHaveLength(2)
  expect(saved.messages[1]).not.toHaveProperty('error')
  expect(saved.messages[1]).not.toHaveProperty('resume')
  const trace = await (
    await f.post(home + 'trace', {
      agent: 'default',
      session,
      turnId: saved.messages[1].turnId,
      after: 0,
    })
  ).json()
  expect(trace.items.at(-1).run).toBe(1)
})

test('does not continue a task after a provider request that cannot clear', async () => {
  const f = await fixture()
  await f.save()
  f.transport.mockResolvedValueOnce(new Response('', { status: 401 }))
  const text = await (await f.run('default', 'denied')).text()
  const events = text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  expect(events.at(-1)).toMatchObject({ type: 'error', code: 'PROVIDER_AUTH' })
  expect(events.some((event: { type: string }) => event.type === 'system')).toBe(false)
  expect(f.transport).toHaveBeenCalledOnce()
})

test('retries a transient model service failure before the turn fails', async () => {
  const f = await fixture()
  await f.save()
  f.transport
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(answer('recovered'))
  const text = await (await f.run('default', 'hello')).text()
  expect(text).toContain('"type":"done"')
  expect(text).toContain('recovered')
  expect(text).not.toContain('自动继续任务')
  expect(f.transport).toHaveBeenCalledTimes(2)
})

test('new and default Beings expose the original owner memory tools and retain explicit claims across restarts', async () => {
  const a = await fixture()
  await a.save()
  await a.create(friend)
  const tools = [
    'fs.write',
    'fs.read',
    'sandbox.exec',
    'memory.read',
    'memory.remember',
    'introspect',
    'session.list',
    'session.read',
  ]
  for (const id of [friend.id, 'default']) {
    expect((await (await a.info(id)).json()).tools).toEqual(tools)
    const request = await a.send(id, 'who are you')
    expect(request.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(
      tools.map((x) => x.replace('.', '_')),
    )
    expect(request.messages[0].content).not.toMatch(/Terminal commands|LocalBody|project rules/i)
  }
  a.transport.mockResolvedValueOnce(
    toolResponse('memory_remember', { label: 'favorite-color', detail: 'green' }),
  )
  const write = await a.send(friend.id, 'save')
  expect(write.messages.at(-1).content).toBe('Saved as a private claim.')
  await a.stop()
  const b = await fixture(a.files)
  const inspect = await b.send(friend.id, 'favorite-color')
  const directory = JSON.stringify(inspect.messages)
  expect(directory).toContain('favorite-color')
  expect(directory).not.toContain('green')
  const ref = inspect.messages
    .map((m: { content: string }) => m.content)
    .join('')
    .match(/[a-f0-9]{24}/)![0]
  b.transport.mockResolvedValueOnce(toolResponse('memory_read', { ref }))
  const read = await b.send(friend.id, 'favorite-color')
  expect(read.messages.at(-1).content).toContain('green')
  expect(JSON.stringify(await b.send('default', 'what?'))).not.toContain('favorite-color')
  const view = await being(b, friend.id)
  expect(view.life.contacts).toBe(4)
  expect(view.budget.interactive).toBe('无限')
  expect(view.memory).toEqual([expect.objectContaining({ text: expect.stringContaining('green') })])
})

test('a CLI identity is the same owner, database, memory, wallet and sleep state in Chat', async () => {
  const a = await fixture()
  const file = join(a.files.root, '.friday', 'being', 'memory.sqlite')
  await mkdir(join(a.files.root, '.friday', 'being'), { recursive: true })
  const db = new DatabaseSync(file)
  const cli = openBeing(db, {
    scope: { tenant: 'local', owner: 'self', id: 'Nova' },
    identity: { name: 'Nova', persona: 'editor', gender: '' },
    allowance: { interactive: 2457600 },
    now: Date.now,
  })
  try {
    cli.record({
      id: 'demo',
      event: 'event',
      label: 'travel',
      detail: 'train',
      source: 'cli',
      expected: 0,
      status: 'claim',
    })
    const v = await (await a.post(home + 'state')).json()
    const id = v.agents.find((p: { name: string }) => p.name === 'Nova').id
    expect((await a.create({ ...second, name: 'Nova' })).status).toBe(400)
    expect((await a.post(home + 'boards', { agent: id, session }, other)).status).toBe(403)
    expect((await a.info(id, other)).status).toBe(403)
    await a.save()
    const input = await a.send(id, 'hello')
    expect(input.messages[0].content).toContain('editor')
    expect(input.messages.at(-2).content).toContain('travel')
    expect(cli.balance().interactive).toBe(2457599)
    cli.sleep()
    const result = await being(a, id)
    expect(result.life.phase).toBe('睡眠中')
    expect(result.dreams).toHaveLength(1)
    const { interactive, maintenance } = cli.balance()
    expect(result.budget).toMatchObject({ interactive, maintenance, pending: false })
    expect(result.score).toBe(Math.round(cli.psyche('general').pleasure))
    expect(result.memory[0].text).toContain('train')
    expect(a.transport).toHaveBeenCalledTimes(1)
    expect((await a.post(home + 'boards', { op: 'dream', agent: id, session })).status).toBe(400)
    expect((await a.post(home + 'memory', { op: 'list', agent: id })).status).toBe(404)
  } finally {
    db.close()
  }
})

test('rejects stale identity operations, oversized messages and unpaired access without model traffic', async () => {
  const f = await fixture()
  await f.save()
  expect((await f.info(second.id)).status).toBe(404)
  expect((await f.run('default', 'x'.repeat(4097))).status).toBe(400)
  expect((await f.post(home + 'boards', { agent: second.id, session })).status).toBe(404)
  expect((await f.post(home + 'boards', { agent: 'default', session: 'wrong' })).status).toBe(400)
  expect((await f.post(home + 'boards', { agent: 'default' })).status).toBe(400)
  expect((await f.post(home + 'being', { agent: 'default', op: 'inspect' })).status).toBe(404)
  expect((await f.run('default', 'hello', other)).status).toBe(403)
  expect(f.transport).not.toHaveBeenCalled()
})
test('does not follow a redirected Being database', async () => {
  const f = await fixture()
  const root = join(f.files.root, '.friday', 'being')
  await mkdir(root, { recursive: true })
  await symlink(f.files.env.FRIDAY_DB, join(root, 'memory.sqlite'))
  expect((await f.post(home + 'state')).status).toBe(503)
})
test('reports depleted native budgets without sending or funding', async () => {
  const a = await fixture()
  const root = join(a.files.root, '.friday', 'being')
  await mkdir(root, { recursive: true })
  const db = new DatabaseSync(join(root, 'memory.sqlite'))
  try {
    const cli = openBeing(db, {
      scope: { tenant: 'local', owner: 'self', id: 'Friday' },
      identity: friday,
      allowance: { interactive: 0 },
      now: Date.now,
    })
    await a.save()
    expect(await (await a.run()).text()).toContain('BEING_BUDGET')
    expect(cli.balance().interactive).toBe(0)
    expect(a.transport).not.toHaveBeenCalled()
  } finally {
    db.close()
  }
})

test('deletion of a displayed conversation also drops its live context without changing native memories', async () => {
  const f = await fixture()
  await f.save()
  await f.send('default', 'obsolete text')
  expect((await f.post(historyPath, forget)).status).toBe(200)
  expect(JSON.stringify(await f.send())).not.toContain('obsolete text')
})

test('the native actor and asynchronous critic inherit the same provider options', async () => {
  const agent = {
    ...mockAgent(),
    stream: false,
    tokenParameter: 'max_tokens' as const,
    timeoutMs: 30000,
  }
  const f = await fixture(undefined, 64, agent, {
    env: { FRIDAY_BEING_CRITIC_MODEL: 'critic-model' },
  })
  const first = await f.send()
  expect(first).toMatchObject({ stream: false, max_tokens: 2048 })
  f.transport.mockResolvedValueOnce(answer('ok')).mockResolvedValueOnce(
    answer(
      JSON.stringify({
        attribution: 'strategy',
        progress: 1,
        social: 0.5,
        knowledge: 0,
        surprise: 0,
        confidence: 1,
      }),
    ),
  )
  const res = await f.run('default', 'thanks')
  expect(await res.text()).toContain('"done"')
  await vi.waitFor(() => expect(f.transport).toHaveBeenCalledTimes(3))
  const review = JSON.parse(String(f.transport.mock.calls[2]![1]!.body))
  expect(review).toMatchObject({
    stream: false,
    model: 'critic-model',
    max_tokens: expect.any(Number),
  })
  expect(review.tools).toBeUndefined()
  await f.stop()
  const g = await fixture(f.files)
  const { budget } = await being(g)
  expect(budget.criticLimit - budget.critic).toBe(11)
})

test('old Chat notes and granted tools stay archived and new profiles persist only a reference', async () => {
  const { openAgentStore } = await import('../server/agent-store')
  const files = await prepare()
  const dir = join(files.root, 'data')
  const original = openAgentStore(dir)
  const old = { ...friday, memory: 'unrelated old fact', skills: ['legacy'], mcp: ['remote'] }
  original.browser(owner).save({ model, agents: [old] })
  original.close()
  const f = await fixture(files)
  await f.create(friend)
  const state = await (await f.post(home + 'state')).json()
  expect(state.agents).toEqual([friday, friend])
  const input = await f.send()
  expect(JSON.stringify(input)).not.toMatch(/unrelated old fact|mcp_remote/)
  await f.stop()
  const saved = openAgentStore(dir)
  try {
    expect(saved.browser(owner).load().agents).toEqual([
      friday,
      { ...friend, persona: '', gender: '' },
    ])
  } finally {
    saved.close()
  }
})
test('the personal stream rejects stale approvals, tool grants, extra context or system messages', async () => {
  const f = await fixture()
  await f.save()
  const path = '/local/default/v1/'
  expect((await f.post(path + 'approve', { session, id: randomUUID(), allow: true })).status).toBe(
    409,
  )
  expect((await f.post(path + 'info')).status).toBe(404)
  expect((await f.request(path + 'run', { headers: f.auth() })).status).toBe(404)
  for (const body of [
    { session: 'bad', message: 'hi' },
    { session, message: '' },
    { session, message: 42 },
    ...['tools', 'context', 'system', 'memory', 'previous', 'prompt'].map((k) => ({
      session,
      message: 'hi',
      [k]: 'override',
    })),
  ]) {
    expect((await f.post(path + 'run', body)).status).toBe(400)
  }
  const native = new DatabaseSync(join(f.files.root, '.friday', 'being', 'memory.sqlite'), {
    readOnly: true,
  })
  try {
    expect(native.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([])
  } finally {
    native.close()
  }
  expect(f.transport).not.toHaveBeenCalled()
})

test('manual connection settings leave unspecified provider options at the native defaults', async () => {
  const manual = await fixture()
  await manual.save()
  const inherited = await fixture(undefined, 64, { ...mockAgent(), ...model })
  expect(await manual.send()).toEqual(await inherited.send())
})

test('only a paired live conversation can answer an exact review once', async () => {
  const f = await fixture()
  await f.save()
  await f.create(friend)
  const path = '/local/default/v1/approve'
  const args = { command: 'printf approved' }
  f.transport.mockResolvedValueOnce(toolResponse('sandbox_exec', args))
  const response = await f.run()
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let data = ''
  while (!data.includes('"type":"approval"')) {
    const next = await reader.read()
    expect(next.done).toBe(false)
    data += decoder.decode(next.value)
  }
  const events = data
    .trim()
    .split('\n')
    .map((row) => JSON.parse(row))
  const { id, note } = events.find((e) => e.type === 'approval')
  expect(note).toContain('outside the workspace')
  expect(events).toContainEqual({ type: 'approval', id, name: 'sandbox.exec', args, note })
  expect(data).not.toContain('"type":"tool"')
  const yes = { session, id, allow: true }
  expect((await f.post(path, yes, other)).status).toBe(403)
  expect((await f.post('/local/' + friend.id + '/v1/approve', yes)).status).toBe(409)
  for (const extra of [{ session: randomUUID() }, { id: randomUUID() }])
    expect((await f.post(path, { ...yes, ...extra })).status).toBe(409)
  for (const extra of [{ session: 'bad' }, { id: 42 }, { allow: 'yes' }, { trust: true }])
    expect((await f.post(path, { ...yes, ...extra })).status).toBe(400)
  expect(f.transport).toHaveBeenCalledOnce()
  expect(await (await f.post(path, yes)).json()).toEqual({ ok: true })
  expect((await f.post(path, yes)).status).toBe(409)
  for (;;) {
    const next = await reader.read()
    if (next.done) break
    data += decoder.decode(next.value)
  }
  expect(data).toContain('"type":"done"')
  expect(data).toContain('approved')
  expect(JSON.parse(String(f.transport.mock.calls[1]![1]!.body)).messages.at(-1).content).toContain(
    'approved',
  )
})

const bodyFile = (root: string, name: string) =>
  join(
    root,
    '.friday',
    'local-body',
    createHash('sha256').update(JSON.stringify(name)).digest('hex') + '.json',
  )
test('the paired owner transfers each Body to one Being and it survives a restart', async () => {
  const f = await fixture()
  const registry = join(f.files.root, '.friday', 'bodies.json')
  const entries = [{ name: 'build', type: 'ssh', target: 'dev@build-box' }]
  await mkdir(join(f.files.root, '.friday'), { recursive: true })
  await writeFile(registry, JSON.stringify({ version: 1, entries, selected: 'local' }))
  await f.save()
  await f.create(friend)
  await f.create(second)
  const path = home + 'body'
  const all = async (agent: string) => (await (await f.post(path, { agent })).json()).bodies
  const read = async (agent: string) => (await all(agent))[0]
  const initial = await read(friend.id)
  expect(initial).toEqual({
    name: 'local',
    type: 'local',
    available: true,
    terminal: true,
    root: expect.any(String),
    policy: { relationship: 'shared' },
    active: true,
  })
  const others = (await all(friend.id)).slice(1)
  expect(others).toMatchObject([
    { name: 'docker', type: 'docker', policy: { relationship: 'none' }, active: false },
    { name: 'remote', type: 'remote', policy: { relationship: 'none' }, active: false },
    { ...entries[0], policy: { relationship: 'none' }, active: false },
  ])
  const grant = { agent: friend.id, body: 'local', relationship: 'private' }
  expect((await f.post(path, grant, other)).status).toBe(403)
  expect((await f.post(path, { ...grant, agent: randomUUID() })).status).toBe(404)
  expect((await f.post(path, { ...grant, body: 'missing' })).status).toBe(404)
  for (const body of [
    {},
    { body: 'local', relationship: 'private' },
    { agent: friend.id, relationship: 'private' },
    { agent: friend.id, body: 'local' },
    { ...grant, agent: 'Ivy' },
    { ...grant, body: 1 },
    { ...grant, relationship: 'admin' },
    { ...grant, relationship: 'borrowed' },
    { ...grant, relationship: 'borrowed', hours: 9999 },
    { ...grant, hours: 1 },
    { ...grant, principal: 'user' },
    { agent: friend.id, hours: 1 },
  ])
    expect((await f.post(path, body)).status).toBe(400)
  expect(await read(friend.id)).toEqual(initial)

  const events = async (id: string) => {
    f.transport.mockResolvedValueOnce(toolResponse('sandbox_exec', { command: 'printf trusted' }))
    const response = await f.run(id)
    const reader = response.body!.getReader()
    let text = ''
    while (!/"type":"(approval|done|error)"/.test(text)) {
      const { value, done } = await reader.read()
      if (done) break
      text += new TextDecoder().decode(value)
    }
    await reader.cancel()
    return text
  }
  const trust = { ...initial, policy: { relationship: 'private' } }
  expect(await (await f.post(path, grant)).json()).toEqual({ bodies: [trust, ...others] })
  expect(await read(second.id)).toEqual(initial)
  const trusted = await events(friend.id)
  expect(trusted).not.toContain('"type":"approval"')
  expect(trusted).toContain('"type":"done"')
  expect(await events(second.id)).toContain('"type":"approval"')
  const file = bodyFile(f.files.root, 'Ivy')
  expect((await stat(file)).mode & 0o777).toBe(0o600)

  const saved = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({ ...saved, relationship: 'borrowed', expiresAt: 1 }))
  expect(await read(friend.id)).toMatchObject({ active: false })
  expect((await (await f.info(friend.id)).json()).tools).toEqual([
    'memory.read',
    'memory.remember',
    'introspect',
    'session.list',
    'session.read',
  ])
  await writeFile(file, 'broken')
  expect(await read(friend.id)).toEqual({ ...initial, policy: null, active: false })
  expect(await (await f.run(friend.id)).text()).toContain('BODY_UNAVAILABLE')
  const lease = { ...grant, relationship: 'borrowed', hours: 8 }
  const lent = await (await f.post(path, lease)).json()
  expect(lent.bodies[0].policy.expiresAt).toBeGreaterThan(Date.now())

  // Another Body keeps its own mode, and the model has to name the one it uses.
  const shared = { ...grant, body: 'build', relationship: 'shared' }
  const both = await (await f.post(path, shared)).json()
  expect(both.bodies.slice(0, 3)).toEqual(lent.bodies.slice(0, 3))
  expect(both.bodies[3].policy).toEqual({ relationship: 'shared' })
  expect((await all(second.id)).slice(1)).toEqual(others)
  f.transport.mockClear()
  await (await f.run(friend.id)).text()
  const request = String(f.transport.mock.calls[0]![1]!.body)
  const write = JSON.parse(request).tools.find(
    (tool: { function: { name: string } }) => tool.function.name === 'fs_write',
  )
  expect(write.function.parameters.required).toContain('body')
  expect(write.function.description).toMatch(/local: .* build: /)
  expect(request).not.toContain('build-box')
  await f.stop()
  const next = await fixture(f.files)
  expect(await (await next.post(path, { agent: friend.id })).json()).toEqual(both)

  await writeFile(registry, 'broken')
  expect((await next.post(path, { agent: friend.id })).status).toBe(503)
})
test('a transfer that cannot be saved reports a service failure', async () => {
  const f = await fixture()
  await f.create(friend)
  await mkdir(bodyFile(f.files.root, 'Ivy'), { recursive: true })
  const response = await f.post(home + 'body', {
    agent: friend.id,
    body: 'local',
    relationship: 'private',
  })
  expect(response.status).toBe(503)
})

import { listenRuntime, runtimeClient } from '@kinyo/being/client'
test.each([true, false])(
  'Chat restores an existing runtime turn after restart, finished=%s',
  async (finished) => {
    const files = await prepare()
    let finish!: (response: Response) => void
    const transport = vi.fn<typeof fetch>(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const service = await listenRuntime(files.root, {}, transport)
    const runtime = runtimeClient(files.root)
    const open = () => fixture(files, 64, undefined, { runtime })
    try {
      const first = await open()
      await first.save()
      const started = await first.run('default', 'one request')
      await started.body!.cancel()
      await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce())
      const turn = (await runtime.call({ op: 'recent', name: 'Friday' }))[0]!
      await first.stop()
      if (finished) {
        finish(answer('still here'))
        await vi.waitFor(async () =>
          expect(await runtime.call({ op: 'recent', name: 'Friday' })).toMatchObject([
            { state: 'done' },
          ]),
        )
      }
      const next = await open()
      const page = async () => (await next.post(historyPath, read)).json()
      if (!finished) {
        expect((await page()).active.turnId).toBe(turn.id)
        const attached = await next.post('/local/default/v1/attach', { session })
        finish(answer('still here'))
        expect(await attached.text()).toContain('still here')
      }
      expect((await page()).messages).toMatchObject([
        { content: 'one request' },
        { status: 'completed', turnId: turn.id, content: 'still here' },
      ])
      expect(transport).toHaveBeenCalledOnce()
      expect(next.transport).not.toHaveBeenCalled()
      expect((await next.post(historyPath, forget)).status).toBe(200)
      expect(await runtime.call({ op: 'recent', name: 'Friday' })).toEqual([])
    } finally {
      await service.close()
    }
  },
)

test('runtime approvals bind to the live turn and reject stale votes', async () => {
  const files = await prepare()
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(toolResponse('sandbox_exec', { command: 'node -v' }))
  const service = await listenRuntime(files.root, {}, transport)
  const runtime = runtimeClient(files.root)
  try {
    const f = await fixture(files, 64, undefined, { runtime })
    await f.save()
    const request = await f.run()
    const reader = request.body!.getReader()
    let data = ''
    while (!data.includes('"approval"')) {
      const chunk = await reader.read()
      if (chunk.done) break
      data += new TextDecoder().decode(chunk.value)
    }
    const vote = JSON.parse(data.trim().split('\n').at(-1)!)
    expect(vote.type).toBe('approval')
    const decide = () => f.post('/local/default/v1/approve', { session, id: vote.id, allow: false })
    expect((await decide()).status).toBe(200)
    await vi.waitFor(async () =>
      expect((await runtime.call({ op: 'recent', name: 'Friday' }))[0]!.state).toBe('DENIED'),
    )
    expect((await decide()).status).toBe(409)
  } finally {
    await service.close()
  }
})

import { createIdentity } from '../packages/core/src/index'
test('an online Being still uses its shared runtime and can access its channel', async () => {
  const files = await prepare()
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(toolResponse('contact_list', {}))
    .mockResolvedValueOnce(answer('online'))
  const service = await listenRuntime(files.root, {}, transport)
  const runtime = runtimeClient(files.root)
  try {
    const f = await fixture(files, 64, undefined, { runtime })
    await f.save()
    expect(
      (
        await f.post(home + 'contacts', {
          agent: 'default',
          op: 'enable',
          name: 'Owner',
          owner: createIdentity().identity.pubkey,
        })
      ).status,
    ).toBe(200)
    expect(await (await f.run()).text()).toContain('online')
    expect(String(transport.mock.calls.at(-1)![1]!.body)).toContain('Owner')
    expect(f.transport).not.toHaveBeenCalled()
    await f.stop()
  } finally {
    await service.close()
  }
})

test('competing history readers share one observer and cannot recreate an unknown turn', async () => {
  const files = await prepare()
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(toolResponse('sandbox_exec', { command: 'node -v' }))
  const service = await listenRuntime(files.root, {}, transport)
  const runtime = runtimeClient(files.root)
  try {
    const first = await fixture(files, 64, undefined, { runtime })
    await first.save()
    const response = await first.run()
    await response.body!.cancel()
    await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce())
    await first.stop()
    const full = await fixture(files, 0, undefined, { runtime })
    expect((await full.post(historyPath, read)).status).toBe(429)
    await full.stop()
    const next = await fixture(files, 64, undefined, { runtime })
    const send = runtime.call
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let requests = 0
    runtime.call = async (c) => {
      const result = await send(c)
      if (++requests === 2) release()
      await gate
      return result
    }
    const pages = await Promise.all(
      [1, 2].map(async () => (await next.post(historyPath, read)).json()),
    )
    expect(pages[0].active.turnId).toBe(pages[1].active.turnId)
    await next.stop()
    await service.close()
    const another = await listenRuntime(files.root, {}, transport)
    try {
      await runtime.call({ op: 'forget', name: 'Friday', session })
      const other = await fixture(files, 64, undefined, { runtime })
      expect((await (await other.post(historyPath, read)).json()).messages.at(-1).error).toBe(
        'INTERRUPTED',
      )
      expect(transport).toHaveBeenCalledOnce()
    } finally {
      await another.close()
    }
  } finally {
    await service.close()
  }
})

test('the original browser request ID survives a lost response and prevents duplicate writes', async () => {
  const f = await fixture()
  await f.save()
  const requestId = randomUUID()
  const path = '/local/default/v1/run'
  const body = { session, requestId, message: 'write once' }
  expect((await f.post(path, { ...body, requestId: 'invalid' })).status).toBe(400)
  const first = await f.post(path, body)
  expect(first.status).toBe(200)
  expect(JSON.parse((await first.text()).split('\n')[0]!).turnId).toBe(requestId)
  const g = await fixture(f.files)
  for (const message of ['write once', 'another write']) {
    const repeated = await g.post(path, { ...body, message })
    expect(repeated.status).toBe(409)
    expect(await repeated.json()).toMatchObject({ error: 'DUPLICATE_TURN', turnId: requestId })
  }
  expect(g.transport).not.toHaveBeenCalled()
  expect((await (await g.post(historyPath, read)).json()).messages).toHaveLength(2)
})

test('a Chat host with no workspace keeps the opt-out when the runtime has a local Body', async () => {
  const files = await prepare()
  const transport = vi.fn<typeof fetch>(async () => answer())
  const service = await listenRuntime(files.root, {}, transport)
  try {
    const f = await fixture(files, 64, undefined, {
      runtime: runtimeClient(files.root),
      env: { FRIDAY_BEING_BODY: 'none' },
    })
    await f.save()
    await (await f.run()).text()
    expect(String(transport.mock.calls[0]![1]!.body)).not.toContain('fs_write')
  } finally {
    await service.close()
  }
})

test('a browser cannot erase a runtime session outside its own Chat history', async () => {
  const files = await prepare()
  const runtime = runtimeClient(files.root)
  const call = vi.spyOn(runtime, 'call').mockResolvedValue(true)
  const f = await fixture(files, 64, undefined, { runtime })
  await f.save()
  expect((await f.post(historyPath, forget)).status).toBe(404)
  expect(call).not.toHaveBeenCalledWith(expect.objectContaining({ op: 'forget' }))
})

test('a paired Chat browser manages the organization and gives its Being the same live directory tool', async () => {
  const f = await fixture()
  const path = home + 'organization'
  const org = async (body: object = { op: 'list' }) => (await f.post(path, body)).json()
  const human = 'human:' + 'a'.repeat(64)
  expect((await f.post(path, { op: 'list' }, other)).status).toBe(403)
  expect(await org()).toEqual({ members: [] })
  expect((await f.post(path, { op: 'add', kind: 'being', id: randomUUID() })).status).toBe(404)
  expect((await f.post(path, { op: 'unknown' })).status).toBe(400)
  expect(
    (await f.post(path, { op: 'add', kind: 'human', id: 'invalid', name: 'Human' })).status,
  ).toBe(400)
  expect(
    (await f.post(path, { op: 'add', kind: 'human', id: 'a'.repeat(64), name: ' ' })).status,
  ).toBe(400)
  expect(await org({ op: 'add', kind: 'being', id: 'default' })).toMatchObject({
    members: [{ id: 'default', name: 'Friday', kind: 'being', address: null }],
  })
  expect(await org({ op: 'add', kind: 'human', id: 'a'.repeat(64), name: 'Human' })).toMatchObject({
    members: [{ id: 'default' }, { id: human, name: 'Human', address: human }],
  })
  expect((await f.post(path, { op: 'add', kind: 'being', id: 'default' })).status).toBe(409)
  expect((await f.post(path, { op: 'move', id: human, parent: 9 })).status).toBe(400)
  expect((await f.post(path, { op: 'move', id: 'unknown', parent: null })).status).toBe(404)
  expect(await org({ op: 'move', id: 'default', parent: human })).toMatchObject({
    members: [
      { id: 'default', parent: human },
      { id: human, parent: null },
    ],
  })
  expect((await f.post(path, { op: 'move', id: human, parent: 'default' })).status).toBe(409)
  expect(await org({ op: 'relations', id: 'default' })).toMatchObject({
    manager: { id: human },
    peers: [],
    reports: [],
  })
  expect((await f.save()).ok).toBe(true)
  expect(await (await f.info()).json()).toMatchObject({
    tools: expect.arrayContaining(['org.relations']),
  })
  expect((await f.create(friend)).ok).toBe(true)
  expect(
    (
      await f.post(home + 'contacts', {
        agent: friend.id,
        op: 'enable',
        owner: 'b'.repeat(64),
        name: 'Owner',
      })
    ).ok,
  ).toBe(true)
  expect(await org({ op: 'add', kind: 'being', id: friend.id })).toMatchObject({
    members: expect.arrayContaining([
      {
        id: friend.id,
        name: friend.name,
        kind: 'being',
        parent: null,
        address: expect.stringMatching(/^being:/),
      },
    ]),
  })

  f.transport
    .mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              tool_calls: [
                {
                  type: 'function',
                  id: 'org',
                  function: { name: 'org_relations', arguments: '{}' },
                },
              ],
            },
          },
        ],
        usage: { completion_tokens: 1, prompt_tokens: 1 },
      }),
    )
    .mockResolvedValueOnce(answer('found'))
  expect(JSON.stringify(await f.send())).toContain(human)
  expect(JSON.stringify(f.transport.mock.calls)).toContain(human)
})

test('the paired owner automatically heads the local organization and Beings get stable inboxes', async () => {
  const f = await fixture()
  const self = { key: 'a'.repeat(64), name: 'Owner' }
  const state = () => f.post(home + 'state', { owner: self })
  const organization = async () => (await f.post(home + 'organization', { op: 'list' })).json()
  expect(
    (
      await f.post(home + 'organization', {
        op: 'add',
        kind: 'human',
        id: self.key,
        name: 'Old entry',
      })
    ).ok,
  ).toBe(true)
  expect(
    (
      await f.post(home + 'contacts', {
        agent: 'default',
        op: 'enable',
        owner: self.key,
        name: self.name,
      })
    ).ok,
  ).toBe(true)
  const { self: address } = await (
    await f.post(home + 'contacts', { agent: 'default', op: 'disable' })
  ).json()
  expect((await state()).ok).toBe(true)
  expect(await organization()).toMatchObject({
    members: expect.arrayContaining([
      { id: 'owner', kind: 'human', name: 'Owner', parent: null, address: 'human:' + self.key },
      {
        id: 'default',
        name: 'Friday',
        kind: 'being',
        parent: 'owner',
        address: expect.stringMatching(/^being:/),
      },
    ]),
  })
  expect((await organization()).members).toHaveLength(2)
  expect(
    await (await f.post(home + 'contacts', { agent: 'default', op: 'read' })).json(),
  ).toMatchObject({ enabled: true, self: address })
  expect((await f.create(friend)).ok).toBe(true)
  const first = await organization()
  const ivy = first.members.find((m: { id: string }) => m.id === friend.id)
  expect(ivy).toMatchObject({ parent: 'owner', address: expect.stringMatching(/^being:/) })
  expect(
    (await f.post(home + 'organization', { op: 'move', id: friend.id, parent: 'default' })).ok,
  ).toBe(true)
  expect((await state()).ok).toBe(true)
  expect((await organization()).members).toContainEqual({ ...ivy, parent: 'default' })
  expect(
    (await f.post(home + 'organization', { op: 'move', id: 'owner', parent: 'default' })).status,
  ).toBe(409)
  expect((await f.post(home + 'state', { owner: { ...self, key: 'invalid' } })).status).toBe(400)
})

test('organization reads bootstrap the owner and local Beings without a configured model', async () => {
  const f = await fixture()
  const result = await f.post(home + 'organization', {
    op: 'list',
    owner: { key: 'a'.repeat(64), name: 'Owner' },
  })
  expect(result.status).toBe(200)
  expect((await result.json()).members).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'owner', parent: null }),
      expect.objectContaining({
        id: 'default',
        parent: 'owner',
        address: expect.stringMatching(/^being:/),
      }),
    ]),
  )
  expect(f.transport).not.toHaveBeenCalled()
})

test('a pending native approval can be decided after the Chat HTTP host restarts', async () => {
  const files = await prepare()
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(toolResponse('sandbox_exec', { command: 'node -v' }))
    .mockResolvedValueOnce(answer('done'))
  const service = await listenRuntime(files.root, {}, transport)
  const runtime = runtimeClient(files.root)
  const open = () => fixture(files, 64, undefined, { runtime })
  try {
    const first = await open()
    await first.save()
    const response = await first.run()
    const reader = response.body!.getReader()
    let events = ''
    while (!events.includes('"approval"')) {
      const chunk = await reader.read()
      if (chunk.done) break
      events += new TextDecoder().decode(chunk.value)
    }
    const vote = JSON.parse(events.trim().split('\n').at(-1)!)
    await reader.cancel()
    await first.stop()
    const next = await open()
    const decision = { session, id: vote.id, allow: false }
    const path = '/local/default/v1/approve'
    expect((await next.post(path, { ...decision, session: randomUUID() })).status).toBe(409)
    expect((await next.post(path, { ...decision, id: randomUUID() })).status).toBe(409)
    expect((await next.post(path, decision)).status).toBe(200)
    await vi.waitFor(async () =>
      expect((await runtime.call({ op: 'recent', name: 'Friday' }))[0]!.state).toBe('DENIED'),
    )
    expect((await next.post(path, decision)).status).toBe(409)
    expect(transport).toHaveBeenCalledOnce()
  } finally {
    await service.close()
  }
})

test('the paired owner can assign a subscription plan per Being and send without an API key', async () => {
  const f = await fixture()
  const route = home + 'plans'
  const settings = (body: unknown, token?: string) => f.post(route, body, token)
  expect((await settings({ op: 'list' }, other)).status).toBe(403)
  expect((await settings({ op: 'list', key: 'extra' })).status).toBe(400)
  expect(await (await settings({ op: 'providers' })).json()).toEqual({
    providers: [
      {
        id: 'chatgpt',
        label: 'ChatGPT',
        title: 'ChatGPT 订阅',
        description: '可为该 Being 选择 ChatGPT 账号。订阅额度用于你主动发起的对话。',
        origin: 'https://auth.openai.com',
      },
    ],
  })
  expect(await (await settings({ op: 'list' })).json()).toEqual({ accounts: [] })
  const first = await settings({ op: 'login', provider: 'chatgpt' })
  expect(first.status).toBe(200)
  const url = new URL((await first.json()).url)
  expect(url.origin).toBe('https://auth.openai.com')
  expect((await settings({ op: 'login', provider: 'chatgpt', account: 'invalid' })).status).toBe(400)
  expect((await settings({ op: 'login', provider: 'unknown' })).status).toBe(400)
  const db = new DatabaseSync(join(f.files.root, '.friday', 'being', 'plans.sqlite'))
  db.prepare(
    'INSERT INTO plan_accounts_v1(provider,id,subject,label,credential) VALUES(?,?,?,?,?)',
  ).run(
    'chatgpt',
    'pilot',
    'fixture',
    'Mock Account',
    JSON.stringify({
      access: 'fixture-access',
      refresh: 'fixture-refresh',
      label: 'Mock Account',
      expires: Date.now() + 3600000,
      client: 'fixture',
      subject: 'fixture',
      scope: 'chatgpt.tokens.use.direct',
    }),
  )
  db.close()
  expect(await (await settings({ op: 'list' })).json()).toEqual({
    accounts: [{ provider: 'chatgpt', id: 'pilot', label: 'Mock Account' }],
  })
  f.transport.mockResolvedValueOnce(Response.json({ data: [{ id: 'model-a' }] }))
  expect(
    await (await settings({ op: 'models', provider: 'chatgpt', account: 'pilot' })).json(),
  ).toEqual({ models: ['model-a'] })
  expect(
    (
      await settings({
        op: 'select',
        agent: friend.id,
        provider: 'chatgpt',
        account: 'pilot',
        model: 'model-a',
      })
    ).status,
  ).toBe(400)
  expect((await settings({ op: 'clear', agent: friend.id })).status).toBe(400)
  expect(
    (
      await settings({
        op: 'select',
        agent: 'default',
        provider: 'chatgpt',
        account: 'pilot',
        model: 'model-a',
      })
    ).status,
  ).toBe(200)
  expect((await f.create(friend)).status).toBe(200)
  expect(await (await f.post(home + 'state')).json()).toMatchObject({
    model: null,
    plans: { default: { provider: 'chatgpt', account: 'pilot', model: 'model-a' } },
  })
  expect(await (await f.info()).json()).toMatchObject({ model: 'model-a' })
  expect((await f.info(friend.id)).status).toBe(409)
  f.transport.mockResolvedValueOnce(
    new Response(
      'data: ' +
        JSON.stringify({
          type: 'response.completed',
          response: {
            usage: { input_tokens: 1, output_tokens: 1 },
            output: [
              { type: 'message', content: [{ type: 'output_text', text: 'From the ChatGPT plan' }] },
            ],
          },
        }) +
        '\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    ),
  )
  const request = await f.send()
  expect(request).toMatchObject({ model: 'model-a', store: false, stream: true })
  expect(f.transport.mock.calls.at(-1)![0]).toBe('https://api.openai.com/v1/responses')
  expect((await settings({ op: 'clear', agent: 'default' })).status).toBe(200)
  expect((await f.info()).status).toBe(409)
  expect((await settings({ op: 'disconnect', provider: 'chatgpt', account: 'pilot' })).status).toBe(
    200,
  )
  expect(await (await settings({ op: 'list' })).json()).toEqual({ accounts: [] })
})

const imageHeaders = {
  'content-type': 'image/png',
  'x-image-width': '10',
  'x-image-height': '20',
  'x-image-magic': '89504e470d0a1a0a',
}
const imagePart = (id: string) => ({
  type: 'x-image' as const,
  id,
  key: 'a'.repeat(43),
  iv: 'b'.repeat(16),
  mime: 'image/png' as const,
  width: 10,
  height: 20,
})
async function upload(
  f: Awaited<ReturnType<typeof fixture>>,
  data: Uint8Array | string = 'ciphertext',
  headers: Record<string, string> = {},
) {
  return f.request('/local/v1/images', {
    method: 'POST',
    headers: { origin: f.base, ...f.auth(), ...imageHeaders, ...headers },
    body: data as BodyInit,
  })
}

test('image upload stores ciphertext, enforces request limits and serves only its owner', async () => {
  const f = await fixture()
  const created = await upload(f)
  expect(created.status).toBe(201)
  const saved = await created.json()
  expect(saved).toMatchObject({ mime: 'image/png', width: 10, height: 20, size: 10 })
  expect(saved.id).toMatch(/^[0-9a-f-]{36}$/)
  const downloaded = await f.request('/local/v1/images/' + saved.id, { headers: f.auth() })
  expect(downloaded.status).toBe(200)
  expect(downloaded.headers.get('content-type')).toBe('application/octet-stream')
  expect(Buffer.from(await downloaded.arrayBuffer()).toString()).toBe('ciphertext')
  expect((await f.request('/local/v1/images/' + saved.id, { headers: f.auth(other) })).status).toBe(403)
  expect((await upload(f, 'x', { authorization: 'Bearer ' + other })).status).toBe(403)
  expect((await f.request('/local/v1/images/' + randomUUID(), { headers: f.auth() })).status).toBe(404)
  expect((await f.request('/local/v1/images/..%2F..', { headers: f.auth() })).status).toBe(404)
  expect((await upload(f, 'x', { 'content-type': 'image/gif' })).status).toBe(415)
  expect((await upload(f, 'x', { 'x-image-magic': '00000000' })).status).toBe(400)
  expect((await upload(f, 'x', { 'x-image-width': '0' })).status).toBe(400)
  expect((await upload(f, Buffer.alloc(0))).status).toBe(400)
  expect((await upload(f, Buffer.alloc(2 * 1024 * 1024 + 1))).status).toBe(413)
  const claim = (body: unknown, headers = f.auth()) =>
    f.request('/local/v1/images/claim', {
      method: 'POST',
      headers: { origin: f.base, ...headers, 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  expect((await claim({ ids: [saved.id] }, f.auth(other))).status).toBe(403)
  expect((await claim('{bad')).status).toBe(400)
  expect((await claim({ ids: 'bad' })).status).toBe(400)
  expect((await claim({ ids: [] })).status).toBe(400)
  expect((await claim({ ids: Array.from({ length: 5 }, () => saved.id) })).status).toBe(400)
  expect((await claim({ ids: [1] })).status).toBe(400)
  expect(await (await claim({ ids: [saved.id] })).json()).toEqual({ claimed: 1 })
  expect(await (await claim({ ids: [saved.id] })).json()).toEqual({ claimed: 0 })
  const claimedRow = new DatabaseSync(join(f.files.root, 'data', 'agent.db'))
  expect(claimedRow.prepare('SELECT agent,session,message_id FROM images WHERE id=?').get(saved.id)).toEqual({
    agent: 'direct',
    session: 'direct',
    message_id: 'direct',
  })
  claimedRow.close()
  expect((await f.request('/local/v1/images', { method: 'GET', headers: f.auth() })).status).toBe(404)
  expect((await f.request('/local/v1/images/' + saved.id, { method: 'POST', headers: { origin: f.base, ...f.auth(), 'content-type': 'application/json' }, body: '{}' })).status).toBe(404)
})

async function encryptedImage() {
  const plain = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
  const key = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt'])
  const iv = webcrypto.getRandomValues(new Uint8Array(12))
  const ciphertext = Buffer.from(
    await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain),
  )
  const raw = Buffer.from(await webcrypto.subtle.exportKey('raw', key))
  return {
    ciphertext,
    key: raw.toString('base64url'),
    iv: Buffer.from(iv).toString('base64url'),
  }
}
test('personal runs carry image parts through history, Being and session cleanup', async () => {
  const f = await fixture()
  await f.save()
  const encrypted = await encryptedImage()
  const created = await (await upload(f, encrypted.ciphertext)).json()
  const part = { ...imagePart(created.id), key: encrypted.key, iv: encrypted.iv }
  const started = await f.post('/local/default/v1/run', { session, message: '', parts: [part] })
  expect(started.status).toBe(200)
  expect(await started.text()).toContain('"type":"done"')
  expect(String(f.transport.mock.calls.at(-1)![1]!.body)).toContain('[图片]')
  const page = await (await f.post(historyPath, read)).json()
  expect(page.messages[0]).toMatchObject({ content: '[图片]', parts: [part] })
  const db = new DatabaseSync(join(f.files.root, 'data', 'agent.db'))
  const row = db.prepare('SELECT agent,session,message_id FROM images WHERE id=?').get(created.id)
  expect(row).toEqual({ agent: 'default', session, message_id: page.messages[0].id })
  db.close()
  expect((await f.post(historyPath, forget)).status).toBe(200)
  const after = new DatabaseSync(join(f.files.root, 'data', 'agent.db'))
  expect(after.prepare('SELECT count(*) AS n FROM images').get()).toEqual({ n: 0 })
  after.close()
  await expect(stat(join(f.files.root, 'data', 'images', created.id))).rejects.toThrow()
  // Invalid run parts are rejected before reaching the Being.
  for (const parts of [[], [{ type: 'x-image' }], Array.from({ length: 17 }, () => part), 'bad'])
    expect((await f.post('/local/default/v1/run', { session, message: '', parts })).status).toBe(400)
  expect((await f.post('/local/default/v1/run', { session, message: '   ' })).status).toBe(400)
})

test('personal startup cleans unsent image orphans older than a day', async () => {
  const files = await prepare()
  const root = join(files.root, 'data')
  await mkdir(root, { recursive: true })
  const store = openAgentStore(root)
  store.close()
  const db = new DatabaseSync(join(root, 'agent.db'))
  const images = createImages(db, root, { now: () => Date.now() - ORPHAN_AGE_MS - 1 })
  const saved = images.save(digest(owner), Buffer.from('orphan'), {
    mime: 'image/png',
    width: 1,
    height: 1,
  })
  db.close()
  expect((await stat(join(root, 'images', saved.id))).size).toBe(6)
  const f = await fixture(files)
  await expect(stat(join(root, 'images', saved.id))).rejects.toThrow()
  const check = new DatabaseSync(join(root, 'agent.db'))
  expect(check.prepare('SELECT count(*) AS n FROM images').get()).toEqual({ n: 0 })
  check.close()
  await f.stop()
})
