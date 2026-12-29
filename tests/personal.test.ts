import { createHash, randomUUID } from 'node:crypto'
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
const empty = { model: null, friends: [] }
const home = '/local/v1/'
const session = randomUUID()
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
) {
  const files = prepared ?? (await prepare())
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => answer())
  const host = await startChat(files.env, files.dist, { transport, maxBridges: capacity, agent })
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
  const friends = (values: unknown, token: string = owner) =>
    post(home + 'friends', { friends: values }, token)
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
  return { files, base, request, auth, post, save, friends, info, run, send, transport, stop }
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
  expect(await (await f.save()).json()).toEqual({ model: publicModel, friends: [] })
  const expected = { model: publicModel, friends: [friend] }
  expect(await (await f.friends([friend])).json()).toEqual(expected)
  expect(f.transport).not.toHaveBeenCalled()
  const { directory } = f.files
  const names = await readdir(directory)
  expect(names).toHaveLength(1)
  expect(names[0]).toMatch(/^[a-f\d]{64}\.bin$/)
  const path = join(directory, names[0]!)
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  expect((await stat(directory)).mode & 0o777).toBe(0o700)
  const raw = await readFile(path)
  for (const value of [owner, model.apiKey, friend.persona]) expect(raw.includes(value)).toBe(false)
  expect(await (await f.post(home + 'state', {}, other)).json()).toEqual(empty)
  expect((await f.info('default', other)).status).toBe(409)
  await f.stop()
  const restarted = await fixture(f.files)
  expect(await (await restarted.post(home + 'state')).json()).toEqual(expected)
  expect(await (await restarted.info(friend.id)).json()).toEqual({
    name: friend.name,
    model: model.model,
    tools: [],
  })
  expect(await (await restarted.post(home + 'reset')).json()).toEqual({
    model: null,
    friends: [friend],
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

test('friend lists are strictly validated before atomic replacement', async () => {
  const { friends, post } = await fixture()
  expect((await friends([friend])).status).toBe(200)
  for (const list of [
    null,
    {},
    [null],
    [friend, friend],
    [{ ...friend, id: 'default' }],
    [{ ...friend, name: ' ' }],
    [{ ...friend, name: 'x'.repeat(41) }],
    [{ ...friend, gender: 'x'.repeat(21) }],
    [{ ...friend, persona: 'x'.repeat(2001) }],
    [{ ...friend, gender: 0 }],
    [{ ...friend, extra: true }],
    Array.from({ length: 21 }, () => ({ ...friend, id: randomUUID() })),
  ]) {
    expect((await friends(list)).status).toBe(400)
  }
  expect(await (await post(home + 'state')).json()).toEqual({ model: null, friends: [friend] })
  const max = Array.from({ length: 20 }, () => ({
    ...friend,
    id: randomUUID(),
    persona: '界'.repeat(2000),
  }))
  expect(await (await friends(max)).json()).toEqual({ model: null, friends: max })
})

test('agent sessions are isolated by token and character even when a session ID is reused', async () => {
  const { save, send, post, friends, info, transport } = await fixture()
  await Promise.all([save(), friends([friend, second])])
  await save({ ...model, apiKey: randomUUID() }, other)
  expect((await info(friend.id, other)).status).toBe(404)
  expect((await info('bad-id')).status).toBe(404)
  const first = await send(friend.id, 'from Ivy')
  expect(first.tools).toBeUndefined()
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
  await friends([{ ...friend, persona: 'Be concise.' }, second])
  const changed = await send(friend.id)
  expect(changed.messages).toHaveLength(2)
  expect(changed.messages[0].content).toContain('Be concise.')
  expect((await send(second.id)).messages[1].content).toBe('from Alex')
  await save()
  expect((await send('default')).messages[1].content).toBe('from default')
  await save({ ...model, apiKey: randomUUID() })
  expect((await send('default')).messages).toHaveLength(2)
  expect((await send('default', 'next', other)).messages[1].content).toBe('from second browser')
  await friends([])
  expect((await info(friend.id)).status).toBe(404)
  expect(
    JSON.stringify(transport.mock.calls.map((call) => JSON.parse(String(call[1]!.body)))),
  ).not.toContain(owner)
})

test('the least recently used idle agent is evicted while an active stream retains its slot', async () => {
  const { save, friends, send, info, transport, run } = await fixture(undefined, 1)
  await save()
  await friends([friend])
  await send()
  await send(friend.id)
  expect((await send()).messages).toHaveLength(2)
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
  expect(await (await post(home + 'reset')).json()).toEqual(empty)
  await vi.waitFor(() => expect(stopped).toHaveBeenCalledOnce())
  await live.body!.cancel().catch(() => undefined)
  expect((await info()).status).toBe(409)
})

test('stored profiles reject tampering and symlinks without returning filesystem details', async () => {
  const { files, save, post } = await fixture()
  const { directory } = files
  await save()
  const path = join(directory, (await readdir(directory))[0]!)
  const data = await readFile(path)
  data[0] = data[0]! ^ 1
  await writeFile(path, data)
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
const linkedState = { agent: 'linked', model: inherited, friends: [] }
function mockAgent() {
  return { ...inherited, apiKey: randomUUID(), owner: digest(owner) }
}
test('a linked Agent is a read-only fallback only for the bound browser', async () => {
  const agent = mockAgent()
  const f = await fixture(undefined, 64, agent)
  expect(await (await f.post(home + 'state')).json()).toEqual(linkedState)
  expect(await (await f.info()).json()).toEqual({ name: 'Friday', model: agent.model, tools: [] })
  expect(await (await f.post(home + 'state', {}, other)).json()).toEqual(empty)
  expect((await f.info('default', other)).status).toBe(409)
  expect((await f.post(home + 'inherit', {}, other)).status).toBe(404)
  expect((await f.save(inherited, other)).status).toBe(400)
  for (const payload of [inherited, { ...inherited, apiKey: '' }, { ...inherited, apiKey: ' ' }])
    expect((await f.save(payload)).status).toBe(400)
  expect(f.transport).not.toHaveBeenCalled()
  expect(await readdir(f.files.directory)).toEqual([])
  expect(await (await f.friends([friend])).json()).toEqual({ ...linkedState, friends: [friend] })
  const first = await f.send(friend.id, 'first')
  expect(first.model).toBe(inherited.model)
  expect(first.tools).toBeUndefined()
  const [url, init] = f.transport.mock.calls[0]!
  expect(url).toBe(inherited.baseURL + '/chat/completions')
  expect(new Headers(init!.headers).get('authorization')).toBe('Bearer ' + agent.apiKey)
  expect(String(init!.body)).not.toContain(agent.apiKey)
  expect(await (await f.post(home + 'inherit')).json()).toEqual({
    ...linkedState,
    friends: [friend],
  })
  expect((await f.send(friend.id)).messages[1].content).toBe('first')
  await f.stop()
  const unlinked = await fixture(f.files)
  expect(await (await unlinked.post(home + 'state')).json()).toEqual({
    model: null,
    friends: [friend],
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
  expect(await (await f.save(custom)).json()).toEqual({ ...linkedState, agent: 'available' })
  expect((await f.send('default', 'custom')).messages).toHaveLength(2)
  expect(new Headers(f.transport.mock.calls.at(-1)![1]!.headers).get('authorization')).toBe(
    'Bearer ' + custom.apiKey,
  )
  expect((await f.save(inherited)).status).toBe(200)
  expect((await f.send()).messages[1].content).toBe('custom')
  expect((await f.post(home + 'inherit', { unexpected: true })).status).toBe(400)
  expect(await (await f.post(home + 'inherit')).json()).toEqual(linkedState)
  expect((await f.send()).messages).toHaveLength(2)
  expect(new Headers(f.transport.mock.calls.at(-1)![1]!.headers).get('authorization')).toBe(
    'Bearer ' + agent.apiKey,
  )
  expect(await (await f.post(home + 'reset')).json()).toEqual({ ...empty, agent: 'available' })
  expect((await f.info()).status).toBe(409)
  expect(await (await f.post(home + 'inherit')).json()).toEqual(linkedState)
  expect((await f.send()).messages).toHaveLength(2)
  await f.post(home + 'reset')
  await f.stop()
  const restarted = await fixture(f.files, 64, agent)
  expect(await (await restarted.post(home + 'state')).json()).toEqual({
    ...empty,
    agent: 'available',
  })
  expect((await restarted.save(inherited)).status).toBe(400)
  expect((await restarted.run()).status).toBe(409)
  expect(await (await restarted.post(home + 'inherit')).json()).toEqual(linkedState)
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
    friends: [],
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
  expect((await link('friends', { friends: [] })).status).toBe(200)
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
  expect(await (await f.post(home + 'state')).json()).toEqual(empty)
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
