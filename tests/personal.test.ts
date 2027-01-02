import { DatabaseSync } from 'node:sqlite'
import { openBeing } from '@kinyo/being'
import { openLibrary, saveModelProfile } from '@kinyo/being/client'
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
import { createPlugins } from '../server/being-plugins'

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
const withModel = <T extends { name: string }>(agent: T) => ({ ...agent, model: model.model })
const empty = { sessions: true, agents: [withModel(friday)] }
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
  options: PersonalOptions & { profile?: boolean } = {},
) {
  const files = prepared ?? (await prepare())
  const { profile = true, ...hostOptions } = options
  if (profile) saveModelProfile(files.root, model)
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => answer())
  const host = await startChat(files.env, files.dist, {
    transport,
    maxBridges: capacity,
    beingHome: files.root,
    binding: { owner: digest(owner) },
    ...hostOptions,
    env: { ...files.env, ...(hostOptions.env ?? {}) },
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
  const plugin = (body: unknown, token: string = owner) => post(home + 'plugins/model', body, token)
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
    plugin,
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
  expect(await (await f.info()).json()).toMatchObject({ name: 'Friday', model: model.model })
  expect(await (await f.create(friend)).json()).toEqual({
    sessions: true,
    agents: [withModel(friday), withModel(friend)],
  })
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
  expect(await (await restarted.post(home + 'state')).json()).toEqual({
    sessions: true,
    agents: [withModel(friday), withModel(friend)],
  })
  expect(await (await restarted.info(friend.id)).json()).toEqual({
    name: friend.name,
    model: model.model,
    tools: [
      'fs.read',
      'fs.write',
      'fs.edit',
      'fs.apply_patch',
      'fs.grep',
      'fs.glob',
      'fs.list',
      'sandbox.exec',
      'memory.read',
      'memory.remember',
      'introspect',
      'session.list',
      'session.read',
      'session.members',
      'memo.add',
      'memo.list',
      'memo.get',
      'memo.update',
      'memo.done',
      'memo.archive',
      'memo.restore',
      'memo.remove',
      'memo.search',
    ],
  })
})

test('model plugin manages the default profile and subscription accounts', async () => {
  const f = await fixture(undefined, 64, { profile: false })
  const providers = [
    {
      id: 'chatgpt',
      label: 'ChatGPT',
      title: 'ChatGPT 订阅',
      description: '可为该 Being 选择 ChatGPT 账号。订阅额度用于你主动发起的对话。',
      origin: 'https://auth.openai.com',
    },
  ]
  expect((await f.plugin({ op: 'overview' }, other)).status).toBe(403)
  expect((await f.plugin({ op: 'overview', extra: true })).status).toBe(400)
  expect(await (await f.plugin({ op: 'overview' })).json()).toEqual({
    providers,
    accounts: [],
    profile: null,
  })
  expect(await (await f.plugin({ op: 'agent', agent: 'default' })).json()).toEqual({
    providers,
    accounts: [],
    selection: null,
  })
  for (const payload of [
    null,
    [],
    {},
    { op: 'unknown' },
    { op: 'save-profile' },
    { op: 'save-profile', baseURL: model.baseURL, model: model.model, extra: true },
    { op: 'save-profile', baseURL: 42, model: model.model, apiKey: model.apiKey },
    {
      op: 'save-profile',
      baseURL: 'http://insecure.invalid',
      model: model.model,
      apiKey: model.apiKey,
    },
    {
      op: 'save-profile',
      baseURL: 'https://user@model.invalid',
      model: model.model,
      apiKey: model.apiKey,
    },
    { op: 'save-profile', baseURL: model.baseURL, model: '', apiKey: model.apiKey },
    { op: 'save-profile', baseURL: model.baseURL, model: 1, apiKey: model.apiKey },
    { op: 'save-profile', baseURL: model.baseURL, model: model.model, apiKey: null },
    { op: 'save-profile', baseURL: model.baseURL, model: model.model, apiKey: 42 },
    { op: 'save-profile', baseURL: model.baseURL, model: model.model, apiKey: 'bad key' },
    { op: 'save-profile', baseURL: model.baseURL, model: model.apiKey, apiKey: model.apiKey },
    { op: 'login', provider: 'unknown' },
    { op: 'login', provider: 'chatgpt', account: 'invalid' },
    { op: 'models', provider: 'chatgpt', account: 'missing' },
    { op: 'select', agent: 'default', provider: 'chatgpt', account: 'missing', model: 'model-a' },
    { op: 'select', agent: randomUUID(), provider: 'chatgpt', account: 'missing', model: 'model-a' },
    { op: 'clear', agent: randomUUID() },
  ]) {
    const res = await f.plugin(payload)
    expect(res.status).toBe(400)
    expect(await res.text()).not.toContain(model.apiKey)
  }
  expect((await f.post(home + 'plugins/unknown', { op: 'x' })).status).toBe(404)
  expect(await (await f.plugin({ op: 'disconnect', provider: 'chatgpt', account: 'missing' })).json()).toEqual({ ok: true })
  expect(
    (
      await f.plugin({
        op: 'save-profile',
        baseURL: model.baseURL,
        model: model.model,
        apiKey: model.apiKey,
      })
    ).status,
  ).toBe(200)
  expect(await (await f.plugin({ op: 'overview' })).json()).toEqual({
    providers,
    accounts: [],
    profile: publicModel,
  })
  expect(
    (await f.plugin({ op: 'save-profile', baseURL: model.baseURL, model: 'updated' })).status,
  ).toBe(200)
  expect(await (await f.plugin({ op: 'overview' })).json()).toMatchObject({
    profile: { baseURL: model.baseURL, model: 'updated' },
  })
  for (const baseURL of ['https://other.invalid/v1', model.baseURL + '/']) {
    expect((await f.plugin({ op: 'save-profile', baseURL, model: model.model })).status).toBe(400)
    expect(
      (await f.plugin({ op: 'save-profile', baseURL, model: model.model, apiKey: '' })).status,
    ).toBe(400)
  }
  expect(f.transport).not.toHaveBeenCalled()
  await f.send()
  const [url, init] = f.transport.mock.calls[0]!
  expect(url).toBe(model.baseURL + '/chat/completions')
  expect(new Headers(init!.headers).get('authorization')).toBe('Bearer ' + model.apiKey)
  expect((await f.plugin({ op: 'clear-profile' })).status).toBe(200)
  expect(await (await f.plugin({ op: 'overview' })).json()).toMatchObject({ profile: null })
  expect(await (await f.info()).json()).not.toHaveProperty('model')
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
    sessions: true,
    agents: [withModel(friday), withModel(friend)],
  })
  expect((await f.remove(friend.id)).status).toBe(400)
  expect((await f.update(friend)).status).toBe(400)
  for (const key of ['skills', 'mcp', 'memory', 'autoMemory', 'modelMemory'])
    expect((await f.create({ ...second, [key]: true })).status).toBe(400)
  expect((await f.create({ ...second, name: friend.name })).status).toBe(400)
  expect((await (await f.post(home + 'state')).json()).agents).toEqual([
    withModel(friday),
    withModel(friend),
  ])
})
test('concurrent creations preserve both and never share context', async () => {
  const f = await fixture()
  await Promise.all([f.create(friend), f.create(second)])
  await f.send(friend.id, 'for ivy')
  const other = await f.send(second.id, 'for alex')
  expect(JSON.stringify(other)).not.toContain('for ivy')
  expect(JSON.stringify(other)).toContain('Alex')
  expect(JSON.stringify(await f.send(friend.id, 'again'))).toContain('for ivy')
})
test('the least recently used idle agent is evicted while an active stream retains its slot', async () => {
  const { create, send, info, transport, run } = await fixture(undefined, 1)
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

test('a Being without a model reports none and fails a turn without a provider request', async () => {
  const f = await fixture(undefined, 64, { profile: false })
  expect(await (await f.info()).json()).toEqual({
    name: 'Friday',
    tools: [
      'fs.read',
      'fs.write',
      'fs.edit',
      'fs.apply_patch',
      'fs.grep',
      'fs.glob',
      'fs.list',
      'sandbox.exec',
      'memory.read',
      'memory.remember',
      'introspect',
      'session.list',
      'session.read',
      'session.members',
      'memo.add',
      'memo.list',
      'memo.get',
      'memo.update',
      'memo.done',
      'memo.archive',
      'memo.restore',
      'memo.remove',
      'memo.search',
    ],
  })
  const res = await f.run()
  expect(res.status).toBe(200)
  const stream = (await res.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  expect(stream.at(-1)).toMatchObject({ type: 'error' })
  expect(f.transport).not.toHaveBeenCalled()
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

test('only an authenticated empty state POST can present a single binding ticket; live linked sessions are revoked on transfer', async () => {
  let authorized = digest(owner)
  const ticket = randomUUID()
  const pair = vi.fn((hash: string, candidate: string) => {
    if (candidate !== ticket) throw Error('Rejected ticket')
    authorized = hash
  })
  const f = await fixture(undefined, 64, {
    binding: {
      get owner() {
        return authorized
      },
      pair,
    },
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
  expect(await (await link('state')).json()).toEqual(empty)
  expect(pair).toHaveBeenLastCalledWith(digest(other), ticket)
  await vi.waitFor(() => expect(stopped).toHaveBeenCalledOnce())
  await live.body!.cancel().catch(() => undefined)
  expect((await f.info()).status).toBe(403)
  expect((await f.post(home + 'state')).status).toBe(403)
  const { messages } = await f.send('default', 'new browser', other)
  expect(messages.at(-1)).toEqual({ role: 'user', content: 'new browser' })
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
  const f = await fixture(undefined, 64, { env: { FRIDAY_BEING_CONTEXT: '20000' } })
  const notes: string[] = []
  const main = (init?: RequestInit) => {
    const { messages } = JSON.parse(String(init!.body))
    const system = String(
      messages.find((message: { role?: string }) => message.role === 'system')?.content ?? '',
    )
    return (
      !system.includes('Condense the supplied messages') && !system.includes('Shorten this note.')
    )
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
test('memo policy is a real system instruction and memo titles enforce 200 code points', async () => {
  const f = await fixture()
  const memoArgs = (title: string) => ({
    title,
    notes: '',
    status: '',
    priority: '',
    due: '',
    tags: '',
    links: '',
    session_id: '',
  })
  const title200 = '中'.repeat(100) + '😀'.repeat(100)
  expect([...title200]).toHaveLength(200)
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_add', memoArgs(title200)))
    .mockResolvedValueOnce(answer('saved 200'))
  await f.send('default', 'memo 200')
  const calls = f.transport.mock.calls.map(([, init]) => JSON.parse(String(init!.body)))
  const first = calls.find((call) =>
    call.messages.some((m: { role?: string; content?: string }) => m.role === 'user' && m.content === 'memo 200'),
  )!
  expect(first.messages[0].role).toBe('system')
  expect(first.messages[0].content).toContain('MEMO POLICY')
  expect(first.messages[0].content).toContain('RAM')
  expect(first.messages[0].content).toContain('硬盘')
  expect(
    first.messages
      .slice(1)
      .every((m: { content?: unknown }) => !String(m.content ?? '').includes('MEMO POLICY')),
  ).toBe(true)
  const memoDb = new DatabaseSync(join(f.files.root, '.friday', 'being', 'memo.sqlite'))
  expect(memoDb.prepare("SELECT title FROM memos WHERE being='Friday'").all()).toEqual([
    { title: title200 },
  ])
  const follow = calls[calls.indexOf(first) + 1]!
  expect(follow.messages[0].role).toBe('system')
  expect(follow.messages[0].content).toContain('MEMO POLICY')
  const activeLine = String(follow.messages[0].content)
    .split('\n')
    .find((line: string) => line.startsWith('memo:'))
  expect(activeLine).toBeDefined()
  expect([...activeLine!].length).toBeLessThanOrEqual(200)

  const title201 = title200 + 'x'
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_add', memoArgs(title201)))
    .mockResolvedValueOnce(answer('rejected 201'))
  await f.send('default', 'memo 201')
  const rejected = f.transport.mock.calls
    .slice(-2)
    .map(([, init]) => JSON.parse(String(init!.body)))
    .flatMap((call) => call.messages)
    .find((m: { role?: string }) => m.role === 'tool')
  const rejectedBody = JSON.parse(String(rejected?.content))
  expect(rejectedBody).toMatchObject({
    ok: false,
    error: {
      code: 'MEMO_TOO_LONG',
      tool: 'memo.add',
      field: 'title',
      limit: 200,
      length: 201,
    },
  })
  expect(rejectedBody.error.message).toContain('at most 200 Unicode code points')
  expect(memoDb.prepare("SELECT title FROM memos WHERE being='Friday'").all()).toEqual([
    { title: title200 },
  ])
  // Alpha.28 optional fields: memo.add with only title/notes, then memo.update with only id+notes.
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_add', { title: '可更新任务', notes: '旧说明' }))
    .mockResolvedValueOnce(answer('added short memo'))
  await f.send('default', 'memo add short')
  const memoId = (
    memoDb.prepare("SELECT id FROM memos WHERE being='Friday' AND title='可更新任务'").get() as {
      id: string
    }
  ).id
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_update', { id: memoId, notes: '更新后的说明' }))
    .mockResolvedValueOnce(answer('updated notes'))
  await f.send('default', 'memo update notes')
  expect(memoDb.prepare('SELECT title,notes FROM memos WHERE being=? AND id=?').get('Friday', memoId)).toEqual({
    title: '可更新任务',
    notes: '更新后的说明',
  })
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_update', { id: memoId, notes: '' }))
    .mockResolvedValueOnce(answer('cleared notes'))
  await f.send('default', 'memo clear notes')
  expect(memoDb.prepare('SELECT title,notes FROM memos WHERE being=? AND id=?').get('Friday', memoId)).toEqual({
    title: '可更新任务',
    notes: '',
  })
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_update', { id: memoId, title: '' }))
    .mockResolvedValueOnce(answer('empty title rejected'))
  await f.send('default', 'memo empty title')
  const emptyTitleResult = JSON.parse(
    String(
      f.transport.mock.calls
        .slice(-2)
        .map(([, init]) => JSON.parse(String(init!.body)))
        .flatMap((call) => call.messages)
        .find((m: { role?: string }) => m.role === 'tool')?.content,
    ),
  )
  expect(emptyTitleResult).toMatchObject({
    ok: false,
    error: { code: 'INVALID_ARGUMENTS', tool: 'memo.update', field: 'title' },
  })
  expect(emptyTitleResult.error.message).toContain('must not be empty')
  expect(memoDb.prepare('SELECT title,notes FROM memos WHERE being=? AND id=?').get('Friday', memoId)).toEqual({
    title: '可更新任务',
    notes: '',
  })
  memoDb.close()
})

test('memo tools isolate sessions, share scope being and reject cross-session access', async () => {
  const f = await fixture()
  const other = randomUUID()
  const ask = async (sessionId: string, message: string) => {
    const res = await f.post('/local/default/v1/run', { session: sessionId, message })
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('"type":"done"')
    return JSON.parse(String(f.transport.mock.calls.at(-1)![1]!.body)) as {
      messages: { role?: string; content?: string }[]
    }
  }
  const toolResult = (body: { messages: { role?: string; content?: string }[] }) =>
    JSON.parse(String(body.messages.at(-1)?.content))
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_add', { title: '当前任务', notes: '说明' }))
    .mockResolvedValueOnce(answer('added current'))
  await ask(session, 'add current memo')
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_add', { title: '全局任务', notes: '共享', scope: 'being' }))
    .mockResolvedValueOnce(answer('added global'))
  await ask(other, 'add global memo')
  const memoDb = new DatabaseSync(join(f.files.root, '.friday', 'being', 'memo.sqlite'))
  const rows = memoDb
    .prepare('SELECT id,title,scope,session_id FROM memos ORDER BY rowid')
    .all() as { id: string; title: string; scope: string; session_id: string | null }[]
  expect(rows).toMatchObject([
    { title: '当前任务', scope: 'session', session_id: session },
    { title: '全局任务', scope: 'being', session_id: null },
  ])
  const currentId = rows[0]!.id
  const globalId = rows[1]!.id

  // Default list is session-only; scope all is current + being global, never another session.
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_list', {}))
    .mockResolvedValueOnce(answer('listed other session'))
  const otherDefault = toolResult(await ask(other, 'list other default'))
  expect(JSON.stringify(otherDefault)).not.toContain('当前任务')
  expect(JSON.stringify(otherDefault)).not.toContain('全局任务')
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_list', { scope: 'all' }))
    .mockResolvedValueOnce(answer('listed other all'))
  const otherAll = JSON.stringify(toolResult(await ask(other, 'list other all')))
  expect(otherAll).toContain('全局任务')
  expect(otherAll).not.toContain('当前任务')
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_list', { scope: 'all' }))
    .mockResolvedValueOnce(answer('listed current all'))
  const currentAll = JSON.stringify(toolResult(await ask(session, 'list current all')))
  expect(currentAll).toContain('当前任务')
  expect(currentAll).toContain('全局任务')

  // Cross-session access is rejected with WRONG_SESSION and leaves the memo unchanged.
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_update', { id: currentId, notes: '越权修改' }))
    .mockResolvedValueOnce(answer('cross update'))
  const crossUpdate = toolResult(await ask(other, 'cross update'))
  expect(crossUpdate).toMatchObject({
    ok: false,
    error: { code: 'WRONG_SESSION', tool: 'memo.update', field: 'id' },
  })
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_get', { id: currentId }))
    .mockResolvedValueOnce(answer('cross get'))
  const crossGet = toolResult(await ask(other, 'cross get'))
  expect(crossGet).toMatchObject({ ok: false, error: { code: 'WRONG_SESSION', tool: 'memo.get' } })
  f.transport
    .mockResolvedValueOnce(toolResponse('memo_get', { id: globalId }))
    .mockResolvedValueOnce(answer('global get'))
  expect(toolResult(await ask(other, 'global get'))).toMatchObject({ id: globalId, title: '全局任务' })
  expect(memoDb.prepare('SELECT notes FROM memos WHERE id=?').get(currentId)).toEqual({ notes: '说明' })

  // System prompt and inspect only include current-session and being-global memos.
  f.transport.mockResolvedValueOnce(answer('other context'))
  const otherContext = await ask(other, 'show context other')
  expect(String(otherContext.messages[0]!.content)).toContain('全局任务')
  expect(String(otherContext.messages[0]!.content)).not.toContain('当前任务')
  f.transport.mockResolvedValueOnce(answer('current context'))
  const currentContext = await ask(session, 'show context current')
  expect(String(currentContext.messages[0]!.content)).toContain('当前任务')
  expect(String(currentContext.messages[0]!.content)).toContain('全局任务')
  memoDb.close()
  const lib = openLibrary(f.files.root, {}, f.files.root)
  try {
    expect(lib.memo.inspect('Friday', other).memos.map((memo) => memo.title)).toEqual(['全局任务'])
    expect(lib.memo.inspect('Friday', session).memos.map((memo) => memo.title).sort()).toEqual([
      '全局任务',
      '当前任务',
    ])
  } finally {
    lib.close()
  }
})

test('old memo rows migrate to session or being scope', async () => {
  const root = await mkdtemp(join(tmpdir(), 'friday-memo-migrate-'))
  try {
    await mkdir(join(root, '.friday', 'being'), { recursive: true })
    const db = new DatabaseSync(join(root, '.friday', 'being', 'memo.sqlite'))
    db.exec(`
      CREATE TABLE memos (
        id TEXT PRIMARY KEY, being TEXT NOT NULL, title TEXT NOT NULL, notes TEXT NOT NULL,
        status TEXT NOT NULL, priority INTEGER NOT NULL, due TEXT, tags TEXT NOT NULL,
        links TEXT NOT NULL, session_id TEXT, created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, completed_at INTEGER
      )
    `)
    const insert = db.prepare(
      'INSERT INTO memos(id,being,title,notes,status,priority,due,tags,links,session_id,created_at,updated_at,completed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    insert.run('old-session', 'Friday', '旧会话任务', '', 'todo', 3, null, '[]', '[]', 's1', 1, 1, null)
    insert.run('old-global', 'Friday', '旧全局任务', '', 'todo', 3, null, '[]', '[]', '', 1, 1, null)
    insert.run('old-null', 'Friday', '旧空任务', '', 'todo', 3, null, '[]', '[]', null, 1, 1, null)
    db.close()
    const lib = openLibrary(root, {}, root)
    try {
      expect(lib.memo.list('Friday', { scope: 'session', session: 's1' }).map((m) => m.id)).toEqual([
        'old-session',
      ])
      expect(lib.memo.list('Friday', { scope: 'being' }).map((m) => m.id).sort()).toEqual([
        'old-global',
        'old-null',
      ])
      expect(lib.memo.list('Friday', { scope: 'all', session: 's1' })).toHaveLength(3)
      expect(lib.memo.list('Friday', { scope: 'session', session: 'other' })).toEqual([])
    } finally {
      lib.close()
    }
    const check = new DatabaseSync(join(root, '.friday', 'being', 'memo.sqlite'))
    expect(check.prepare('SELECT id,scope,session_id FROM memos ORDER BY id').all()).toEqual([
      { id: 'old-global', scope: 'being', session_id: null },
      { id: 'old-null', scope: 'being', session_id: null },
      { id: 'old-session', scope: 'session', session_id: 's1' },
    ])
    check.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('an interrupted turn keeps its tool result in the next request context', async () => {
  const f = await fixture()
  f.transport
    .mockResolvedValueOnce(
      toolResponse('memo_add', {
        title: '中断任务',
        notes: '',
        status: '',
        priority: '',
        due: '',
        tags: '',
        links: '',
        session_id: '',
      }),
    )
    .mockImplementationOnce(
      (_url, init) =>
        new Promise<Response>((_, reject) =>
          init!.signal!.addEventListener('abort', () => reject(Error('aborted'))),
        ),
    )
  const live = await f.run('default', '记下中断任务')
  await vi.waitFor(() => expect(f.transport).toHaveBeenCalledTimes(2))
  expect(await (await f.post('/local/default/v1/stop', { session })).json()).toEqual({ ok: true })
  await live.body!.cancel()
  await vi.waitFor(async () =>
    expect((await (await f.post(historyPath, read)).json()).messages[1].error).toBe('STOP'),
  )
  f.transport.mockResolvedValueOnce(answer('continued'))
  const body = await f.send('default', '继续')
  const json = JSON.stringify(body)
  expect(json).toContain('记下中断任务')
  expect(json).toContain('memo_add')
  expect(json).toContain('中断任务')
  expect(json).toContain('继续')
})

test('trace queries are scoped, paged and removed with a session', async () => {
  const f = await fixture()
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
  const f = await fixture(undefined, 64, {
    profile: false,
    env: { FRIDAY_API_KEY: model.apiKey },
  })
  await mkdir(join(f.files.root, '.friday'), { recursive: true })
  await writeFile(
    join(f.files.root, '.friday', 'config.json'),
    JSON.stringify({
      provider: {
        type: 'openai-compatible',
        baseURL: model.baseURL,
        model: model.model,
        apiKeyEnv: 'FRIDAY_API_KEY',
        timeoutMs: 50,
      },
    }),
    { mode: 0o600 },
  )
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
  await a.create(friend)
  const tools = [
    'fs.read',
    'fs.write',
    'fs.edit',
    'fs.apply_patch',
    'fs.grep',
    'fs.glob',
    'fs.list',
    'sandbox.exec',
    'memory.read',
    'memory.remember',
    'introspect',
    'session.list',
    'session.read',

    'session.members',
    'memo.add',
    'memo.list',
    'memo.get',
    'memo.update',
    'memo.done',
    'memo.archive',
    'memo.restore',
    'memo.remove',
    'memo.search',
  ]
  for (const id of [friend.id, 'default']) {
    expect((await (await a.info(id)).json()).tools).toEqual(tools)
    const request = await a.send(id, 'who are you')
    expect(
      request.tools.map((t: { function: { name: string } }) => t.function.name).sort(),
    ).toEqual(tools.map((x) => x.replace('.', '_')).sort())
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
    expect(await (await a.run()).text()).toContain('BEING_BUDGET')
    expect(cli.balance().interactive).toBe(0)
    expect(a.transport).not.toHaveBeenCalled()
  } finally {
    db.close()
  }
})

test('deletion of a displayed conversation also drops its live context without changing native memories', async () => {
  const f = await fixture()
  await f.send('default', 'obsolete text')
  expect((await f.post(historyPath, forget)).status).toBe(200)
  expect(JSON.stringify(await f.send())).not.toContain('obsolete text')
})

test('the native actor and asynchronous critic use the Being default provider', async () => {
  const f = await fixture(undefined, 64, {
    env: { FRIDAY_BEING_CRITIC_MODEL: 'critic-model' },
  })
  const first = await f.send()
  expect(first).toMatchObject({ model: model.model, stream: false })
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
  original.browser(owner).save({ agents: [old] })
  original.close()
  const f = await fixture(files)
  await f.create(friend)
  const state = await (await f.post(home + 'state')).json()
  expect(state.agents).toEqual([withModel(friday), withModel(friend)])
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
  expect(f.transport).not.toHaveBeenCalled()
})

test('only a paired live conversation can answer an exact review once', async () => {
  const f = await fixture()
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

    'session.members',
    'memo.add',
    'memo.list',
    'memo.get',
    'memo.update',
    'memo.done',
    'memo.archive',
    'memo.restore',
    'memo.remove',
    'memo.search',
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
    const open = () => fixture(files, 64, { runtime })
    try {
      const first = await open()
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
    const f = await fixture(files, 64, { runtime })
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
    const f = await fixture(files, 64, { runtime })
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
    const first = await fixture(files, 64, { runtime })
    const response = await first.run()
    await response.body!.cancel()
    await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce())
    await first.stop()
    const full = await fixture(files, 0, { runtime })
    expect((await full.post(historyPath, read)).status).toBe(429)
    await full.stop()
    const next = await fixture(files, 64, { runtime })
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
      const other = await fixture(files, 64, { runtime })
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
    const f = await fixture(files, 64, {
      runtime: runtimeClient(files.root),
      env: { FRIDAY_BEING_BODY: 'none' },
    })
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
  const f = await fixture(files, 64, { runtime })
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
  const open = () => fixture(files, 64, { runtime })
  try {
    const first = await open()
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

test('adding a Being keeps existing connections when their profiles are unchanged', async () => {
  const f = await fixture()
  await f.send()
  expect((await f.create(friend)).status).toBe(200)
  const body = await f.send()
  expect(body.messages.at(-1).content).toBe('test')
  expect(f.transport).toHaveBeenCalledTimes(2)
})

test('a connection evicted while a retiring turn drains is not reopened', async () => {
  let authorized = digest(owner)
  const ticket = randomUUID()
  const pair = vi.fn((hash: string, candidate: string) => {
    if (candidate !== ticket) throw Error('Rejected ticket')
    authorized = hash
  })
  const f = await fixture(undefined, 64, {
    binding: {
      get owner() {
        return authorized
      },
      pair,
    },
  })
  expect(
    (
      await f.post(home + 'contacts', {
        agent: 'default',
        op: 'enable',
        owner: 'b'.repeat(64),
        name: 'Owner',
      })
    ).status,
  ).toBe(200)
  let release!: () => void
  const held = new Promise<Response>((resolve) => {
    release = () => resolve(answer('late'))
  })
  f.transport.mockImplementationOnce(() => held)
  const live = await f.run('default', 'hold')
  await vi.waitFor(() => expect(f.transport).toHaveBeenCalledOnce())
  const link = (token: string) =>
    f.request(home + 'state', {
      method: 'POST',
      headers: {
        ...f.auth(token),
        origin: f.base,
        'content-type': 'application/json',
        'x-friday-link': ticket,
      },
      body: '{}',
    })
  const third = randomUUID()
  expect((await link(other)).status).toBe(200)
  const enabling = f.post(
    home + 'contacts',
    { agent: 'default', op: 'enable', owner: 'c'.repeat(64), name: 'Owner' },
    other,
  )
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect((await link(third)).status).toBe(200)
  release()
  expect((await enabling).status).toBe(200)
  await live.body!.cancel().catch(() => undefined)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(f.transport).toHaveBeenCalledTimes(1)
  expect((await f.post(home + 'contacts', { agent: 'default', op: 'read' }, other)).status).toBe(
    403,
  )
})

test('the paired owner can select a subscription plan per Being through the model plugin', async () => {
  const f = await fixture()
  expect((await f.plugin({ op: 'login', provider: 'chatgpt' }, other)).status).toBe(403)
  const first = await f.plugin({ op: 'login', provider: 'chatgpt' })
  expect(first.status).toBe(200)
  const url = new URL((await first.json()).url)
  expect(url.origin).toBe('https://auth.openai.com')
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
  expect(await (await f.plugin({ op: 'overview' })).json()).toMatchObject({
    accounts: [{ provider: 'chatgpt', id: 'pilot', label: 'Mock Account' }],
  })
  f.transport.mockResolvedValueOnce(Response.json({ data: [{ id: 'model-a' }] }))
  expect(
    await (await f.plugin({ op: 'models', provider: 'chatgpt', account: 'pilot' })).json(),
  ).toEqual({ models: ['model-a'] })
  expect(
    (
      await f.plugin({
        op: 'select',
        agent: friend.id,
        provider: 'chatgpt',
        account: 'pilot',
        model: 'model-a',
      })
    ).status,
  ).toBe(400)
  expect((await f.plugin({ op: 'clear', agent: friend.id })).status).toBe(400)
  expect(
    (
      await f.plugin({
        op: 'select',
        agent: 'default',
        provider: 'chatgpt',
        account: 'pilot',
        model: 'model-a',
      })
    ).status,
  ).toBe(200)
  expect(await (await f.plugin({ op: 'agent', agent: 'default' })).json()).toMatchObject({
    selection: { provider: 'chatgpt', account: 'pilot', model: 'model-a' },
  })
  expect((await f.create(friend)).status).toBe(200)
  expect(await (await f.post(home + 'state')).json()).toEqual({
    sessions: true,
    agents: [
      { ...friday, model: 'model-a' },
      { ...friend, model: model.model },
    ],
  })
  expect(await (await f.info()).json()).toMatchObject({ model: 'model-a' })
  expect(await (await f.info(friend.id)).json()).toMatchObject({ model: model.model })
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
  expect((await f.plugin({ op: 'clear', agent: 'default' })).status).toBe(200)
  expect(await (await f.info()).json()).toMatchObject({ model: model.model })
  expect(
    (await f.plugin({ op: 'disconnect', provider: 'chatgpt', account: 'pilot' })).status,
  ).toBe(200)
  expect(await (await f.plugin({ op: 'overview' })).json()).toMatchObject({ accounts: [] })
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

test('unified sessions merge local Being transcripts with the Being runtime adapter', async () => {
  const runtimeList = vi.fn(async (name: string) => ({
    items: [
      {
        session,
        title: 'Duplicate local',
      },
      {
        session: 'a2a-1',
        title: 'Project room',
        goal: 'Ship Phase 1',
        kind: 'a2a',
        participants: [
          { kind: 'agent', id: 'Friday', name: 'Friday', principalId: 'owner' },
          { kind: 'agent', id: 'Ivy', name: 'Ivy', principalId: 'other' },
        ],
        members: [
          { actorId: 'Friday', role: 'participant' },
          { actorId: 'Ivy', role: 'participant' },
          { actorId: 'owner', role: 'observer' },
        ],
        lastMessage: { senderId: 'Ivy', senderName: 'Ivy', text: 'hello', at: 1700000000 },
        unread: 2,
        status: 'running',
        nextCheckAt: 1700000100,
        interest: 0.4,
        relevance: 0.8,
      },
      { session: 'a2a-2', title: 'Quiet room', status: 'idle', lastMessage: 'older', updatedAt: 1600000000 },
      { session: 'internal-group', title: '读书会', kind: 'group', status: 'idle', lastMessage: 'hidden' },
      { session: 'group:chat1', title: '读书会', kind: 'a2a', status: 'idle', lastMessage: 'hidden too' },
    ],
  }))
  const runtimeRead = vi.fn(async (_name: string, id: string) =>
    id === 'missing'
      ? null
      : {
          messages: [
            { id: 'm1', senderId: 'self', senderKind: 'human', role: 'user', text: 'hello', at: 1700000000000 },
            { id: 'm2', senderId: 'Ivy', senderName: 'Ivy', text: 'reply', role: 'assistant', at: 1700000001000 },
          ],
        },
  )
  const runtimeStop = vi.fn(async () => true)
  const runtimeInterject = vi.fn(async () => true)
  const sessionRuntime = {
    list: runtimeList,
    read: runtimeRead,
    stop: runtimeStop,
    interject: runtimeInterject,
  }
  const f = await fixture(undefined, 64, { sessionRuntime })
  await f.send('default', 'hello local')
  const path = home + 'sessions'
  const post = (body: unknown) => f.post(path, body)
  const list = await (await post({ op: 'list' })).json()
  expect(list.items).toHaveLength(3)
  expect(list.items.map((item: { title: string }) => item.title)).not.toContain('读书会')
  expect(list.items.find((item: { id: string }) => item.id === 'a2a:Friday:a2a-1')).toMatchObject({
    kind: 'a2a',
    title: 'Project room',
    goal: 'Ship Phase 1',
    unread: 2,
    status: 'running',
    nextCheckAt: 1700000100000,
    interest: 0.4,
    relevance: 0.8,
    lastMessage: 'hello',
  })
  expect(list.items.find((item: { id: string }) => item.id === `local:default:${session}`)).toMatchObject({
    id: `local:default:${session}`,
    kind: 'human',
    title: 'hello local',
    status: 'idle',
    participants: [
      { kind: 'human', id: 'self', name: '我' },
      { kind: 'agent', id: 'default', name: 'Friday' },
    ],
    lastMessage: 'hello',
  })
  expect(list.items.find((item: { id: string }) => item.id === 'a2a:Friday:a2a-2')).toMatchObject({ title: 'Quiet room' })
  expect(runtimeList).toHaveBeenCalledWith('Friday')

  const localId = `local:default:${session}`
  expect(await (await post({ op: 'read', session: localId })).json()).toMatchObject({
    messages: [
      { senderId: 'self', senderName: '我', senderKind: 'human', role: 'user', text: 'hello local' },
      { senderId: 'default', senderName: 'Friday', senderKind: 'agent', role: 'assistant' },
    ],
  })
  expect(await (await post({ op: 'read', session: 'a2a:Friday:a2a-1' })).json()).toEqual({
    messages: [
      { id: 'm1', senderId: 'self', senderName: '我', senderKind: 'human', role: 'user', text: 'hello', at: 1700000000000 },
      { id: 'm2', senderId: 'Ivy', senderName: 'Ivy', senderKind: 'agent', role: 'assistant', text: 'reply', at: 1700000001000 },
    ],
  })
  expect((await post({ op: 'read', session: 'a2a:Friday:missing' })).status).toBe(404)
  expect((await post({ op: 'read', session: `local:default:${randomUUID()}` })).status).toBe(404)
  expect((await post({ op: 'read', session: `local:${randomUUID()}:${session}` })).status).toBe(404)
  expect((await post({ op: 'read', session: 'a2a:Other:a2a-1' })).status).toBe(404)
  expect((await post({ op: 'read', session: 'a2a:Friday:group:chat1' })).status).toBe(404)
  expect((await post({ op: 'read', session: 'a2a:Friday:group%3Achat1' })).status).toBe(404)
  expect(runtimeRead).not.toHaveBeenCalledWith('Friday', 'group:chat1')
  expect((await post({ op: 'read', session: 'bad' })).status).toBe(400)
  expect((await post({ op: 'read', session: 1 })).status).toBe(400)

  // Archiving hides only A2A sessions from the default list and can be restored.
  for (const invalid of [
    { op: 'archive' },
    { op: 'archive', session: '' },
    { op: 'archive', session: 1 },
    { op: 'archive', session: localId },
    { op: 'archive', session: 'group:chat1' },
    { op: 'archive', session: 'a2a:Friday:group:chat1' },
    { op: 'archive', session: 'a2a:Friday:group%3Achat1' },
    { op: 'unarchive', session: localId },
    { op: 'unarchive', session: 'group:chat1' },
    { op: 'archived', extra: true },
  ])
    expect((await post(invalid)).status).toBe(400)
  expect(await (await post({ op: 'archive', session: 'a2a:Friday:a2a-1' })).json()).toEqual({ ok: true })
  const hidden = await (await post({ op: 'list' })).json()
  expect(hidden.items.map((item: { id: string }) => item.id)).not.toContain('a2a:Friday:a2a-1')
  expect(hidden.items.map((item: { id: string }) => item.id)).toContain('a2a:Friday:a2a-2')
  const archived = await (await post({ op: 'archived' })).json()
  expect(archived.items).toEqual([
    expect.objectContaining({ id: 'a2a:Friday:a2a-1', title: 'Project room', kind: 'a2a' }),
  ])
  expect(await (await post({ op: 'unarchive', session: 'a2a:Friday:a2a-1' })).json()).toEqual({ ok: true })
  expect((await (await post({ op: 'list' })).json()).items.map((item: { id: string }) => item.id)).toContain(
    'a2a:Friday:a2a-1',
  )
  expect(await (await post({ op: 'archived' })).json()).toEqual({ items: [] })
  expect(await (await post({ op: 'unarchive', session: 'a2a:Friday:a2a-1' })).json()).toEqual({ ok: true })

  expect(await (await post({ op: 'stop', session: localId })).json()).toEqual({ ok: true })
  expect(await (await post({ op: 'stop', session: 'a2a:Friday:a2a-1' })).json()).toEqual({ ok: true })
  expect(runtimeStop).toHaveBeenCalledWith('Friday', 'a2a-1')
  runtimeStop.mockResolvedValueOnce(false)
  expect(await (await post({ op: 'stop', session: 'a2a:Friday:a2a-1' })).json()).toEqual({ ok: false })

  expect(await (await post({ op: 'interject', session: 'a2a:Friday:a2a-1', text: '  owner note  ' })).json()).toEqual({ ok: true })
  expect(runtimeInterject).toHaveBeenCalledWith('Friday', 'a2a-1', 'owner note', undefined)
  expect(await (await post({ op: 'interject', session: 'a2a:Friday:a2a-1', text: '  to ivy  ', to: 'ivy' })).json()).toEqual({ ok: true })
  expect(runtimeInterject).toHaveBeenCalledWith('Friday', 'a2a-1', 'to ivy', 'ivy')
  runtimeInterject.mockResolvedValueOnce(false)
  expect(await (await post({ op: 'interject', session: 'a2a:Friday:a2a-1', text: 'again' })).json()).toEqual({ ok: false })

  // Local interjection starts a normal transcript turn without an HTTP stream.
  const before = f.transport.mock.calls.length
  expect(await (await post({ op: 'interject', session: localId, text: ' follow up ' })).json()).toEqual({ ok: true })
  await vi.waitFor(() => expect(f.transport.mock.calls.length).toBeGreaterThan(before))
  await vi.waitFor(async () => {
    const page = await (await post({ op: 'read', session: localId })).json()
    expect(page.messages.at(-1)).toMatchObject({ senderId: 'default', role: 'assistant' })
  })

  // A busy local session refuses interjection until it is stopped.
  let abort: AbortSignal | undefined
  f.transport.mockImplementationOnce(
    (_input, init) =>
      new Promise((_resolve, reject) => {
        abort = init!.signal!
        abort.addEventListener('abort', () => reject(Error('abort')))
      }),
  )
  const held = await f.run('default', 'hold on')
  expect(held.status).toBe(200)
  const busyList = await (await post({ op: 'list' })).json()
  expect(busyList.items.find((item: { id: string }) => item.id === localId)).toMatchObject({
    status: 'running',
  })
  expect((await post({ op: 'interject', session: localId, text: 'now' })).status).toBe(409)
  expect((await post({ op: 'interject', session: `local:default:${randomUUID()}`, text: 'now' })).status).toBe(404)
  expect(await (await post({ op: 'stop', session: localId })).json()).toEqual({ ok: true })
  await held.text()

  expect((await post({ op: 'rename', session: localId, title: 'x' })).status).toBe(400)
  expect((await post({ op: 'rename', session: 'a2a:Friday:a2a-1', title: 'x' })).status).toBe(503)
  expect((await post({ op: 'rename', session: 'a2a:Other:a2a-1', title: 'x' })).status).toBe(404)
  for (const invalid of [
    {},
    { op: 'list', extra: true },
    { op: 'unknown' },
    { op: 'read' },
    { op: 'read', session: '' },
    { op: 'stop' },
    { op: 'rename' },
    { op: 'rename', session: '' },
    { op: 'rename', session: 'a2a:Friday:a2a-1', title: '' },
    { op: 'rename', session: 'a2a:Friday:a2a-1', title: 1 },
    { op: 'rename', session: 1, title: 'x' },
    { op: 'rename', session: 'a2a:Friday:a2a-1', title: 'x'.repeat(81) },
    { op: 'interject', session: 'a2a:Friday:a2a-1', text: '   ' },
    { op: 'interject', session: 'a2a:Friday:a2a-1', text: 'x'.repeat(4097) },
    { op: 'interject', session: 1, text: 'x' },
    { op: 'interject', session: 'a2a:Friday:a2a-1', text: 1 },
    { op: 'interject', session: 'a2a:Friday:a2a-1', text: 'x', to: 1 },
    { op: 'interject', session: 'a2a:Friday:a2a-1', text: 'x', to: '' },
    { op: 'interject', session: 'a2a:Friday:a2a-1', text: 'x', to: 'a'.repeat(129) },
  ])
    expect((await post(invalid)).status).toBe(400)
})

test('unified sessions dedupe an A2A session listed by both participants and keep canonical actions', async () => {
  const sid = randomUUID()
  const sid2 = randomUUID()
  const sid3 = randomUUID()
  const sid4 = randomUUID()
  let mirrorTitle = '镜像会话'
  let friendAddress = ''
  const runtimeList = vi.fn(async (name: string) => ({
    items:
      name === 'Friday'
        ? [
            {
              session: sid,
              title: '周五视角',
              kind: 'a2a',
              participants: [
                { kind: 'agent', id: 'default', name: 'Friday', principalId: 'owner' },
                { kind: 'agent', id: friend.id, name: 'Ivy', principalId: 'owner' },
              ],
              members: [
                { actorId: 'default', role: 'participant' },
                { actorId: friend.id, role: 'participant' },
              ],
              lastMessage: 'old',
              unread: 1,
              status: 'idle',
            },
            {
              session: sid2,
              title: '只有周五有消息',
              kind: 'a2a',
              participants: [
                { kind: 'agent', id: 'default', name: 'Friday', principalId: 'owner' },
                { kind: 'agent', id: friend.id, name: 'Ivy', principalId: 'owner' },
              ],
              members: [],
              lastMessage: 'only',
              unread: 0,
              status: 'running',
            },
            {
              session: sid3,
              title: mirrorTitle,
              kind: 'a2a',
              participants: [
                { kind: 'agent', id: 'default', name: 'Friday', principalId: 'owner' },
                { kind: 'agent', id: friendAddress.slice(6), name: friendAddress, principalId: friendAddress.slice(6) },
              ],
              members: [
                { actorId: 'default', role: 'participant' },
                { actorId: friend.id, role: 'participant' },
              ],
              lastMessage: 'mirror-f',
              unread: 2,
              status: 'idle',
            },
            { session: 'human-archived', kind: 'human', title: '人归档', lastMessage: 'h', unread: 0, status: 'idle' },
            { session: 'human-plain', kind: 'human', title: '人普通', lastMessage: 'h', unread: 0, status: 'idle' },
          ]
        : name === 'Ivy'
          ? [
              {
                session: sid,
                title: 'Ivy 视角',
                goal: '共享目标',
                kind: 'a2a',
                participants: [
                  { kind: 'agent', id: friend.id, name: 'Ivy', principalId: 'owner' },
                  { kind: 'agent', id: 'extra', name: 'Extra', principalId: 'owner' },
                ],
                members: [
                  { actorId: friend.id, role: 'participant' },
                  { actorId: 'extra', role: 'participant' },
                ],
                lastMessage: 'new',
                unread: 3,
                status: 'running',
                updatedAt: 200,
              },
              {
                session: sid2,
                title: 'Ivy 空消息',
                kind: 'a2a',
                participants: [
                  { kind: 'agent', id: 'default', name: 'Friday', principalId: 'owner' },
                  { kind: 'agent', id: friend.id, name: 'Ivy', principalId: 'owner' },
                ],
                members: [],
                lastMessage: '',
                unread: 1,
                status: 'stopped',
              },
              {
                session: sid4,
                title: mirrorTitle,
                kind: 'a2a',
                participants: [
                  { kind: 'agent', id: friend.id, name: 'Ivy', principalId: 'owner' },
                  { kind: 'agent', id: 'friday-pub', name: 'Friday', principalId: 'owner' },
                ],
                members: [
                  { actorId: friend.id, role: 'participant' },
                  { actorId: 'friday-pub', role: 'participant' },
                ],
                lastMessage: 'mirror-i',
                unread: 4,
                status: 'running',
              },
            ]
          : [],
  }))
  const runtimeRead = vi.fn(async (name: string) => ({
    messages: [{ id: 'm1', senderId: name, senderName: name, text: name, role: 'assistant', at: 1 }],
  }))
  const runtimeStop = vi.fn(async () => true)
  const runtimeInterject = vi.fn(async () => true)
  const rename = vi.fn(async (_name: string, id: string, title: string) => {
    if (id === sid3 || id === sid4) mirrorTitle = title
    return true
  })
  const f = await fixture(undefined, 64, {
    sessionRuntime: { list: runtimeList, read: runtimeRead, stop: runtimeStop, interject: runtimeInterject, rename },
  })
  expect((await f.create(friend)).status).toBe(200)
  const path = home + 'sessions'
  const post = (body: unknown) => f.post(path, body)
  const rawDb = new DatabaseSync(join(f.files.root, 'data', 'agent.db'))
  const owner = (rawDb.prepare('SELECT owner FROM agents LIMIT 1').get() as { owner: string }).owner
  rawDb.prepare('INSERT INTO archived_a2a(owner,session_id,archived_at) VALUES(?,?,?)').run(owner, 'a2a:Friday:human-archived', 1)
  rawDb.prepare('INSERT INTO archived_a2a(owner,session_id,archived_at) VALUES(?,?,?)').run(owner, 'local:bad', 1)
  friendAddress = 'being:' + 'f'.repeat(64)
  rawDb.prepare('INSERT INTO organization_members(owner,id,name,kind,address) VALUES(?,?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET address=excluded.address,name=excluded.name').run(owner, friend.id, friend.name, 'being', friendAddress)
  rawDb.close()
  const list = await (await post({ op: 'list' })).json()
  const a2a = list.items.filter((item: { kind: string }) => item.kind === 'a2a')
  expect(a2a).toHaveLength(3)
  expect(list.items.find((item: { title: string }) => item.title === '人普通')).toMatchObject({
    id: 'a2a:Friday:human-plain',
  })
  expect(list.items.some((item: { title: string }) => item.title === '人归档')).toBe(false)
  expect(a2a.find((item: { title: string }) => item.title === '周五视角')).toMatchObject({
    id: `a2a:Friday:${sid}`,
    goal: '共享目标',
    unread: 3,
    status: 'running',
    lastMessage: 'new',
  })
  expect(a2a.find((item: { title: string }) => item.title === '周五视角').participants).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'default' }),
      expect.objectContaining({ id: friend.id }),
      expect.objectContaining({ id: 'extra' }),
    ]),
  )
  expect(a2a.find((item: { title: string }) => item.title === '周五视角').members).toHaveLength(3)
  expect(a2a.find((item: { title: string }) => item.title === '只有周五有消息')).toMatchObject({
    id: `a2a:Friday:${sid2}`,
    lastMessage: 'only',
    status: 'running',
    unread: 1,
  })
  const mirror = a2a.find((item: { title: string }) => item.title === '镜像会话')
  expect(mirror).toMatchObject({
    id: `a2a:Friday:${sid3}`,
    lastMessage: 'mirror-i',
    status: 'running',
    unread: 4,
  })
  expect(mirror.participants).toHaveLength(2)
  expect(mirror.participants.map((actor: { name: string }) => actor.name).sort()).toEqual(['Friday', 'Ivy'])
  expect(mirror.members).toHaveLength(2)
  expect(await (await post({ op: 'rename', session: `a2a:Friday:${sid3}`, title: '镜像改名' })).json()).toEqual({ ok: true })
  expect(rename).toHaveBeenCalledWith('Friday', sid3, '镜像改名')
  expect(rename).toHaveBeenCalledWith('Ivy', sid4, '镜像改名')
  expect((await (await post({ op: 'list' })).json()).items.filter((item: { title: string }) => item.title === '镜像改名')).toHaveLength(1)
  expect(await (await post({ op: 'read', session: `a2a:Friday:${sid}` })).json()).toMatchObject({
    messages: [{ text: 'Friday' }],
  })
  expect(runtimeRead).toHaveBeenCalledWith('Friday', sid)
  expect(await (await post({ op: 'rename', session: `a2a:Friday:${sid}`, title: '统一' })).json()).toEqual({ ok: true })
  expect(rename).toHaveBeenCalledWith('Friday', sid, '统一')
  expect(await (await post({ op: 'stop', session: `a2a:Friday:${sid}` })).json()).toEqual({ ok: true })
  expect(runtimeStop).toHaveBeenCalledWith('Friday', sid)
  expect(await (await post({ op: 'interject', session: `a2a:Friday:${sid}`, text: 'hi ivy', to: friend.id })).json()).toEqual({ ok: true })
  expect(runtimeInterject).toHaveBeenCalledWith('Ivy', sid, 'hi ivy', 'Ivy')
  expect(await (await post({ op: 'interject', session: `a2a:Friday:${sid}`, text: 'hi friday', to: 'default' })).json()).toEqual({ ok: true })
  expect(runtimeInterject).toHaveBeenCalledWith('Friday', sid, 'hi friday', 'Friday')
  expect(await (await post({ op: 'archive', session: `a2a:Friday:${sid}` })).json()).toEqual({ ok: true })
  const hidden = await (await post({ op: 'list' })).json()
  expect(hidden.items.filter((item: { kind: string }) => item.kind === 'a2a').map((item: { id: string }) => item.id).sort()).toEqual([
    `a2a:Friday:${sid2}`,
    `a2a:Friday:${sid3}`,
  ].sort())
  const archived = await (await post({ op: 'archived' })).json()
  expect(archived.items).toHaveLength(2)
  expect(archived.items.find((item: { title: string }) => item.title === '周五视角')).toMatchObject({ id: `a2a:Friday:${sid}`, unread: 3, status: 'running', lastMessage: 'new' })
  expect(archived.items.find((item: { title: string }) => item.title === '人归档')).toMatchObject({ id: 'a2a:Friday:human-archived' })
  expect(await (await post({ op: 'unarchive', session: `a2a:Friday:${sid}` })).json()).toEqual({ ok: true })
  expect((await (await post({ op: 'list' })).json()).items.filter((item: { kind: string }) => item.kind === 'a2a')).toHaveLength(3)
  // Archiving the canonical mirror session also hides the other participant's mirror.
  expect(await (await post({ op: 'archive', session: `a2a:Friday:${sid3}` })).json()).toEqual({ ok: true })
  expect((await (await post({ op: 'list' })).json()).items.filter((item: { kind: string }) => item.kind === 'a2a')).toHaveLength(2)
  expect(await (await post({ op: 'unarchive', session: `a2a:Friday:${sid3}` })).json()).toEqual({ ok: true })
  expect((await (await post({ op: 'list' })).json()).items.filter((item: { kind: string }) => item.kind === 'a2a')).toHaveLength(3)
})

test('unified rename tolerates canonical list failure and mirror rename errors', async () => {
  const rename = vi.fn(async (name: string) => {
    if (name === 'Ivy') throw Error('MIRROR_DOWN')
    return true
  })
  const list = vi.fn<(...args: unknown[]) => Promise<{ items: unknown[] }>>(async () => ({ items: [] }))
  const f = await fixture(undefined, 64, {
    sessionRuntime: {
      list,
      read: vi.fn(async () => ({ messages: [] })),
      stop: vi.fn(async () => true),
      interject: vi.fn(async () => true),
      rename,
    },
  })
  expect((await f.create(friend)).status).toBe(200)
  const post = (body: unknown) => f.post(home + 'sessions', body)
  list.mockRejectedValueOnce(Error('LIST_DOWN'))
  expect(await (await post({ op: 'rename', session: 'a2a:Friday:s1', title: '第一次' })).json()).toEqual({ ok: true })
  expect(rename).toHaveBeenCalledWith('Friday', 's1', '第一次')
  list
    .mockResolvedValueOnce({
      items: [
        {
          session: 's1',
          title: 'Old',
          kind: 'a2a',
          participants: [
            { kind: 'agent', id: 'default', name: 'Friday', principalId: 'owner' },
            { kind: 'agent', id: friend.id, name: 'Ivy', principalId: 'owner' },
          ],
        },
      ],
    })
    .mockResolvedValueOnce({
      items: [
        { session: 'h1', kind: 'human', title: '普通' },
        {
          session: 's2',
          title: 'Old',
          kind: 'a2a',
          participants: [
            { kind: 'agent', id: friend.id, name: 'Ivy', principalId: 'owner' },
            { kind: 'agent', id: 'friday-pub', name: 'Friday', principalId: 'owner' },
          ],
        },
      ],
    })
  expect(await (await post({ op: 'rename', session: 'a2a:Friday:s1', title: '第二次' })).json()).toEqual({ ok: true })
  expect(rename).toHaveBeenCalledWith('Friday', 's1', '第二次')
  expect(rename).toHaveBeenCalledWith('Ivy', 's2', '第二次')
})

test('unified sessions rename runtime sessions and report availability', async () => {
  const rename = vi.fn(async (_name: string, _session: string, _title: string): Promise<unknown> => true)
  const f = await fixture(undefined, 64, {
    sessionRuntime: {
      list: vi.fn(async () => ({ items: [] })),
      read: vi.fn(async () => ({ messages: [] })),
      stop: vi.fn(async () => true),
      interject: vi.fn(async () => true),
      rename,
    },
  })
  const post = (body: unknown) => f.post(home + 'sessions', body)
  expect(await (await post({ op: 'rename', session: 'a2a:Friday:a2a-1', title: '  新名字  ' })).json()).toEqual({ ok: true })
  expect(rename).toHaveBeenCalledWith('Friday', 'a2a-1', '新名字')
  rename.mockResolvedValueOnce(false)
  expect(await (await post({ op: 'rename', session: 'a2a:Friday:a2a-1', title: '另一个' })).json()).toEqual({ ok: false })
  rename.mockRejectedValueOnce(Error('unavailable'))
  expect((await post({ op: 'rename', session: 'a2a:Friday:a2a-1', title: '失败' })).status).toBe(503)
})

test('unified sessions tolerate a missing or failing Being adapter', async () => {
  const local = await fixture()
  await local.send('default', 'local only')
  const list = await (await local.post(home + 'sessions', { op: 'list' })).json()
  expect(list.items).toHaveLength(1)
  expect((await local.post(home + 'sessions', { op: 'read', session: 'a2a:Friday:a2a-1' })).status).toBe(404)
  expect((await local.post(home + 'sessions', { op: 'stop', session: 'a2a:Friday:a2a-1' })).status).toBe(404)
  expect((await local.post(home + 'sessions', { op: 'interject', session: 'a2a:Friday:a2a-1', text: 'hi' })).status).toBe(404)
  expect((await local.post(home + 'sessions', { op: 'rename', session: 'a2a:Friday:a2a-1', title: 'x' })).status).toBe(404)
  expect(await (await local.post(home + 'sessions', { op: 'archived' })).json()).toEqual({ items: [] })

  const failing = {
    list: vi.fn(async () => {
      throw Error('unavailable')
    }),
    read: vi.fn(async () => {
      throw Error('unavailable')
    }),
    stop: vi.fn(async () => {
      throw Error('unavailable')
    }),
    interject: vi.fn(async () => {
      throw Error('unavailable')
    }),
  }
  const f = await fixture(undefined, 64, { sessionRuntime: failing })
  expect(await (await f.post(home + 'sessions', { op: 'list' })).json()).toEqual({ items: [] })
  expect((await f.post(home + 'sessions', { op: 'read', session: 'a2a:Friday:a2a-1' })).status).toBe(503)
  expect((await f.post(home + 'sessions', { op: 'stop', session: 'a2a:Friday:a2a-1' })).status).toBe(503)
  expect((await f.post(home + 'sessions', { op: 'interject', session: 'a2a:Friday:a2a-1', text: 'hi', to: 'a1' })).status).toBe(503)
  expect((await f.post(home + 'sessions', { op: 'list' }, other)).status).toBe(403)
  expect(await (await f.post(home + 'sessions', { op: 'archived' })).json()).toEqual({ items: [] })
})

test('Being chat.subsessions tools archive and restore A2A sessions in the Chat store', async () => {
  const sessionRuntime = {
    list: vi.fn(async () => ({
      items: [
        { session: 'a2a-1', title: 'Project room', kind: 'a2a', status: 'idle' },
        { session: 'a2a-2', title: 'Quiet room', kind: 'a2a', status: 'idle' },
      ],
    })),
    read: vi.fn(async () => ({ messages: [] })),
    stop: vi.fn(async () => true),
    interject: vi.fn(async () => true),
  }
  const f = await fixture(undefined, 64, { sessionRuntime })
  const plugins = createPlugins({ home: f.files.root, env: { FRIDAY_CHAT_HOME: join(f.files.root, 'data') } })
  try {
    const sub = plugins.find((plugin) => plugin.id === 'chat.subsessions')!
    expect(sub.tools?.({ name: 'Friday' })).toBeUndefined()
    const tools = sub.tools!({ name: 'Friday', device: digest(owner) })!.tools
    const archive = tools.find((tool) => tool.name === 'chat.subsessions.archive')!
    const restore = tools.find((tool) => tool.name === 'chat.subsessions.restore')!
    expect(archive.description).toContain('Archive')
    expect(archive.fields).toEqual(['session'])
    expect(JSON.parse(await archive.execute({}, {} as never))).toEqual({ ok: false, error: 'INVALID_SESSION' })
    expect(JSON.parse(await archive.execute({ session: 'local:default:x' }, {} as never))).toEqual({
      ok: false,
      error: 'NOT_A2A',
    })
    expect(JSON.parse(await archive.execute({ session: 'a2a:Ivy:a2a-1' }, {} as never))).toEqual({
      ok: false,
      error: 'FORBIDDEN_SESSION',
    })
    const post = (body: unknown) => f.post(home + 'sessions', body)
    expect(await (await post({ op: 'list' })).json()).toMatchObject({
      items: [{ id: 'a2a:Friday:a2a-1' }, { id: 'a2a:Friday:a2a-2' }],
    })
    expect(JSON.parse(await archive.execute({ session: 'a2a:Friday:a2a-1' }, {} as never))).toEqual({
      ok: true,
      archived: true,
      session: 'a2a:Friday:a2a-1',
    })
    expect((await (await post({ op: 'list' })).json()).items.map((item: { id: string }) => item.id)).toEqual([
      'a2a:Friday:a2a-2',
    ])
    expect(await (await post({ op: 'archived' })).json()).toMatchObject({
      items: [{ id: 'a2a:Friday:a2a-1', title: 'Project room' }],
    })
    const check = new DatabaseSync(join(f.files.root, 'data', 'agent.db'))
    expect(check.prepare('SELECT session_id FROM archived_a2a WHERE owner=?').all(digest(owner))).toEqual([
      { session_id: 'a2a:Friday:a2a-1' },
    ])
    check.close()
    expect(JSON.parse(await restore.execute({ session: 'a2a:Friday:a2a-1' }, {} as never))).toEqual({
      ok: true,
      restored: true,
      session: 'a2a:Friday:a2a-1',
    })
    expect((await (await post({ op: 'list' })).json()).items.map((item: { id: string }) => item.id)).toEqual([
      'a2a:Friday:a2a-1',
      'a2a:Friday:a2a-2',
    ])
    expect(await (await post({ op: 'archived' })).json()).toEqual({ items: [] })
  } finally {
    for (const plugin of plugins) await plugin.close?.()
  }
})


test('unified local interjection reports the bridge capacity limit', async () => {
  const f = await fixture(undefined, 1)
  const second = { id: randomUUID(), name: 'Ivy', gender: '', persona: '' }
  expect((await f.create(second)).ok).toBe(true)
  await f.send('default', 'seed')
  await f.send(second.id, 'friend seed')
  let reject!: (error: Error) => void
  f.transport.mockImplementationOnce(
    (_input, init) =>
      new Promise((_resolve, fail) => {
        reject = fail
        init!.signal!.addEventListener('abort', () => fail(Error('abort')))
      }),
  )
  const held = await f.run('default', 'hold')
  expect(held.status).toBe(200)
  const res = await f.post(home + 'sessions', {
    op: 'interject',
    session: `local:${second.id}:${session}`,
    text: 'inject',
  })
  expect(res.status).toBe(429)
  await f.post('/local/default/v1/stop', { session })
  await held.text()
  reject(Error('done'))
})

test('the owner deletes a Being, cleans all Chat data and leaves other Beings intact', async () => {
  const removed: string[] = []
  const f = await fixture(undefined, 64, {
    env: { FRIDAY_BEING_GROUP_BRIDGE_BEING: 'Friday' },
    groupsSyncTtlMs: 0,
    groupBridge: { notify() {} },
    deleteNative: async (name) => {
      removed.push(name)
      return { name, deleted: true, removed: { memos: 2 } }
    },
  })
  const third = { id: randomUUID(), name: 'Third', gender: '', persona: '' }
  expect((await f.create(friend)).status).toBe(200)
  expect((await f.create(second)).status).toBe(200)
  expect((await f.create(third)).status).toBe(200)
  expect(
    (
      await f.post(home + 'state', {
        owner: { key: 'b'.repeat(64), name: 'Owner' },
      })
    ).status,
  ).toBe(200)
  expect(
    (
      await f.post(home + 'contacts', {
        agent: friend.id,
        op: 'enable',
        owner: 'b'.repeat(64),
        name: 'Owner',
      })
    ).status,
  ).toBe(200)
  const friendBook = await (await f.post(home + 'contacts', { agent: friend.id, op: 'read' })).json()
  expect(
    (
      await f.post(home + 'contacts', {
        agent: 'default',
        op: 'enable',
        owner: 'b'.repeat(64),
        name: 'Owner',
      })
    ).status,
  ).toBe(200)
  expect(
    (
      await f.post(home + 'contacts', {
        agent: 'default',
        op: 'save',
        contact: { id: friendBook.self, name: friend.name, kind: 'agent', channel: 'chat' },
      })
    ).status,
  ).toBe(200)
  expect(
    (
      await f.post(home + 'contacts', {
        agent: 'default',
        op: 'save',
        contact: { id: 'c'.repeat(64), name: 'Other', kind: 'agent', channel: 'chat' },
      })
    ).status,
  ).toBe(200)
  expect(
    (
      await f.post(home + 'contacts', {
        agent: 'default',
        op: 'signer',
        body: 'body1',
        id: friendBook.self,
      })
    ).status,
  ).toBe(200)
  expect(
    (
      await f.post(home + 'contacts', {
        agent: 'default',
        op: 'signer',
        body: 'body2',
        id: 'c'.repeat(64),
      })
    ).status,
  ).toBe(200)
  expect(
    (
      await f.post(home + 'contacts', {
        agent: second.id,
        op: 'enable',
        owner: 'b'.repeat(64),
        name: 'Owner',
      })
    ).status,
  ).toBe(200)
  expect(
    (
      await f.post(home + 'contacts', {
        agent: second.id,
        op: 'save',
        contact: { id: friendBook.self, name: friend.name, kind: 'agent', channel: 'chat' },
      })
    ).status,
  ).toBe(200)
  expect(
    (
      await f.post(home + 'contacts', {
        agent: third.id,
        op: 'enable',
        owner: 'b'.repeat(64),
        name: 'Owner',
      })
    ).status,
  ).toBe(200)
  const board = (agent: string, memo: string) =>
    f.post(home + 'boards', {
      agent,
      session,
      board: { data: { memo: [memo] }, cards: [] },
    })
  expect((await board(friend.id, 'friend')).status).toBe(200)
  expect((await board(second.id, 'second')).status).toBe(200)
  await f.send(friend.id, 'friend turn')
  await f.send(second.id, 'second turn')
  const group = await (
    await f.post(home + 'groups', {
      op: 'create',
      title: 'Team',
      members: [
        { id: friend.id, name: friend.name, kind: 'being', role: 'participant' },
        { id: second.id, name: second.name, kind: 'being', role: 'participant' },
      ],
    })
  ).json()
  const groupId = group.group.id as string
  const otherGroup = await (
    await f.post(home + 'groups', {
      op: 'create',
      title: 'Other',
      members: [{ id: second.id, name: second.name, kind: 'being', role: 'participant' }],
    })
  ).json()
  expect(otherGroup.group.members.map((member: { id: string }) => member.id)).toContain(second.id)
  const moved = await f.post(home + 'organization', {
    op: 'move',
    id: second.id,
    parent: friend.id,
  })
  expect(moved.status).toBe(200)
  const ownerHash = digest(owner)
  const db = new DatabaseSync(join(f.files.root, 'data', 'agent.db'))
  for (const [agent, peer] of [
    [friend.id, 'peer-friend'],
    [second.id, 'peer-second'],
  ] as const) {
    db.prepare('INSERT INTO deliveries VALUES(?,?,?,?)').run(ownerHash, agent, peer, 1)
    db.prepare('INSERT INTO answered VALUES(?,?,?)').run(ownerHash, agent, peer)
  }
  db.prepare('INSERT INTO archived_a2a VALUES(?,?,?)').run(
    ownerHash,
    `a2a:${encodeURIComponent(friend.name)}:${randomUUID()}`,
    1,
  )
  db.prepare('INSERT INTO archived_a2a VALUES(?,?,?)').run(
    ownerHash,
    `a2a:${encodeURIComponent(second.name)}:${randomUUID()}`,
    2,
  )
  const helper = openAgentStore(join(f.files.root, 'data'))
  const codec = helper.browser(owner).codec
  helper.close()
  db.prepare('INSERT INTO group_messages VALUES(?,?,?,?,?)').run(
    ownerHash,
    groupId,
    'message-1',
    1,
    codec.seal(`group-message:${groupId}`, {
      id: 'message-1',
      groupId,
      senderId: 'owner',
      senderName: 'Owner',
      senderKind: 'human',
      role: 'user',
      text: 'history',
      at: 1,
    }),
  )
  const imageId = randomUUID()
  await mkdir(join(f.files.root, 'data', 'images'), { recursive: true })
  await writeFile(join(f.files.root, 'data', 'images', imageId), 'image')
  db.prepare('INSERT INTO images VALUES(?,?,?,?,?,?,?,?,?,?)').run(
    ownerHash,
    imageId,
    'image/png',
    1,
    1,
    5,
    1,
    friend.id,
    session,
    'message-1',
  )
  db.close()

  const response = await f.request('/local/v1/being/' + friend.id, {
    method: 'DELETE',
    headers: { origin: f.base, ...f.auth() },
  })
  expect(response.status).toBe(200)
  const result = await response.json()
  expect(removed).toEqual([friend.name])
  expect(result).toMatchObject({
    ok: true,
    deleted: { id: friend.id, name: friend.name },
    being: { name: friend.name, deleted: true, removed: { memos: 2 } },
    cleaned: {
      contacts: 1,
      contactReferences: 2,
      deliveries: 1,
      answered: 1,
      organization: { removed: true, movedReports: 1 },
      groups: { memberships: 1, groups: 1 },
      archivedA2A: 1,
      boards: 1,
      sessions: 1,
      images: 1,
      agents: 1,
      traces: expect.any(Number),
    },
  })
  expect(result.cleaned.traces).toBeGreaterThan(0)

  const check = new DatabaseSync(join(f.files.root, 'data', 'agent.db'))
  expect(
    check.prepare('SELECT id FROM agents WHERE owner=? ORDER BY id').all(ownerHash),
  ).toEqual(expect.arrayContaining([{ id: 'default' }, { id: second.id }]))
  expect(check.prepare('SELECT id FROM agents WHERE owner=? AND id=?').get(ownerHash, friend.id)).toBeUndefined()
  expect(check.prepare('SELECT count(*) AS n FROM contact_books WHERE owner=? AND agent=?').get(ownerHash, friend.id)).toEqual({ n: 0 })
  expect(check.prepare('SELECT count(*) AS n FROM deliveries WHERE owner=? AND agent=?').get(ownerHash, friend.id)).toEqual({ n: 0 })
  expect(check.prepare('SELECT count(*) AS n FROM answered WHERE owner=? AND agent=?').get(ownerHash, friend.id)).toEqual({ n: 0 })
  expect(check.prepare('SELECT count(*) AS n FROM deliveries WHERE owner=? AND agent=?').get(ownerHash, second.id)).toEqual({ n: 1 })
  expect(check.prepare('SELECT count(*) AS n FROM boards WHERE owner=? AND agent=?').get(ownerHash, friend.id)).toEqual({ n: 0 })
  expect(check.prepare('SELECT count(*) AS n FROM boards WHERE owner=? AND agent=?').get(ownerHash, second.id)).toEqual({ n: 1 })
  expect(check.prepare('SELECT count(*) AS n FROM chat_sessions WHERE owner=? AND agent=?').get(ownerHash, friend.id)).toEqual({ n: 0 })
  expect(check.prepare('SELECT count(*) AS n FROM chat_messages WHERE owner=? AND agent=?').get(ownerHash, friend.id)).toEqual({ n: 0 })
  expect(check.prepare('SELECT count(*) AS n FROM images WHERE owner=? AND id=?').get(ownerHash, imageId)).toEqual({ n: 0 })
  expect(check.prepare('SELECT count(*) AS n FROM archived_a2a WHERE owner=?').get(ownerHash)).toEqual({ n: 1 })
  expect(check.prepare('SELECT count(*) AS n FROM group_messages WHERE owner=? AND group_id=?').get(ownerHash, groupId)).toEqual({ n: 1 })
  expect(
    check.prepare('SELECT parent FROM organization_members WHERE owner=? AND id=?').get(ownerHash, second.id),
  ).toEqual({ parent: 'owner' })
  expect(
    check.prepare('SELECT count(*) AS n FROM organization_members WHERE owner=? AND id=?').get(ownerHash, friend.id),
  ).toEqual({ n: 0 })
  check.close()
  const groupList = await (await f.post(home + 'groups', { op: 'list' })).json()
  expect(groupList.groups).toHaveLength(2)
  const team = groupList.groups.find((item: { id: string }) => item.id === groupId)
  expect(team.members.map((member: { id: string }) => member.id)).not.toContain(friend.id)
  expect(team.members.map((member: { id: string }) => member.id)).toContain(second.id)
  const history = await (await f.post(home + 'groups', { op: 'read', group: groupId })).json()
  expect(history.messages).toMatchObject([{ id: 'message-1', text: 'history' }])
  const defaultBook = await (await f.post(home + 'contacts', { agent: 'default', op: 'read' })).json()
  expect(defaultBook.contacts.some((contact: { id: string }) => contact.id === friendBook.self)).toBe(false)
  expect(defaultBook.bodyOwners).toEqual({ body2: 'c'.repeat(64) })
  const secondBook = await (await f.post(home + 'contacts', { agent: second.id, op: 'read' })).json()
  expect(secondBook.contacts.some((contact: { id: string }) => contact.id === friendBook.self)).toBe(false)
  expect(await f.request('/local/v1/being/' + friend.id, { method: 'DELETE', headers: { origin: f.base, ...f.auth() } })).toMatchObject({ status: 404 })
})

test('deleting a Being enforces owner, existence, last Being and explicit native/cleanup errors', async () => {
  let mode: 'ok' | 'notfound' | 'last' | 'fail' | 'string' = 'ok'
  const f = await fixture(undefined, 64, {
    deleteNative: async (name) => {
      if (mode === 'notfound') throw Error('NOT_FOUND')
      if (mode === 'last') throw Error('LAST_BEING')
      if (mode === 'fail') throw Error('boom')
      if (mode === 'string') throw 'LAST_BEING'
      return { name, deleted: true }
    },
  })
  const del = (id: string, token = owner) =>
    f.request('/local/v1/being/' + encodeURIComponent(id), {
      method: 'DELETE',
      headers: { origin: f.base, ...f.auth(token) },
    })
  expect(await (await del('default')).json()).toEqual({ error: 'LAST_BEING' })
  expect((await del('default')).status).toBe(409)
  expect((await f.create(friend)).status).toBe(200)
  expect(await (await del(friend.id, other)).json()).toEqual({ error: 'FORBIDDEN' })
  expect(await (await del('missing')).json()).toEqual({ error: 'NOT_FOUND' })
  expect(
    (
      await f.request('/local/v1/being/%E0%A4%A', {
        method: 'DELETE',
        headers: { origin: f.base, ...f.auth() },
      })
    ).status,
  ).toBe(400)
  mode = 'last'
  const last = await del(friend.id)
  expect(last.status).toBe(409)
  expect(await last.json()).toEqual({ error: 'LAST_BEING' })
  mode = 'string'
  const stringError = await del(friend.id)
  expect(stringError.status).toBe(409)
  expect(await stringError.json()).toEqual({ error: 'LAST_BEING' })
  mode = 'fail'
  const failed = await del(friend.id)
  expect(failed.status).toBe(502)
  expect(await failed.json()).toEqual({ error: 'BEING_DELETE_FAILED' })
  expect((await f.create(second)).status).toBe(200)
  mode = 'ok'
  expect((await del(friend.id)).status).toBe(200)

  const blocker = new DatabaseSync(join(f.files.root, 'data', 'agent.db'))
  blocker.exec(
    "CREATE TRIGGER block_agent_delete BEFORE DELETE ON agents BEGIN SELECT RAISE(ABORT,'locked'); END",
  )
  const cleanup = await del(second.id)
  expect(cleanup.status).toBe(503)
  expect(await cleanup.json()).toEqual({ error: 'CLEANUP_FAILED' })
  blocker.exec('DROP TRIGGER block_agent_delete')
  blocker.close()
  const ownerHash = digest(owner)
  const readAgents = () => {
    const db = new DatabaseSync(join(f.files.root, 'data', 'agent.db'))
    try {
      return (db.prepare('SELECT id FROM agents WHERE owner=? ORDER BY position').all(ownerHash) as { id: string }[]).map((row) => row.id)
    } finally {
      db.close()
    }
  }
  expect(readAgents()).toContain(second.id)
  mode = 'notfound'
  const retry = await del(second.id)
  expect(retry.status).toBe(200)
  expect((await retry.json()).being).toMatchObject({ name: second.name, alreadyDeleted: true })
  expect(readAgents()).toEqual(['default'])
})


test('deleting a Being calls the real Being runtime through IPC and refreshes managed channels', async () => {
  const files = await prepare()
  const service = await listenRuntime(files.root, {}, vi.fn<typeof fetch>())
  const runtime = runtimeClient(files.root)
  try {
    const f = await fixture(files, 64, { runtime })
    expect((await f.create(friend)).status).toBe(200)
    expect((await f.create(second)).status).toBe(200)
    const lib = openLibrary(files.root, {}, files.root)
    lib.memo.add(friend.name, { title: 'delete me', scope: 'being' })
    expect(lib.list().map((identity) => identity.name)).toContain(friend.name)
    lib.close()
    const response = await f.request('/local/v1/being/' + friend.id, {
      method: 'DELETE',
      headers: { origin: f.base, ...f.auth() },
    })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      ok: true,
      deleted: { id: friend.id, name: friend.name },
      being: { name: friend.name, deleted: true, removed: { memos: 1 } },
      cleaned: { agents: 1 },
    })
    const after = openLibrary(files.root, {}, files.root)
    expect(after.list().map((identity) => identity.name)).not.toContain(friend.name)
    expect(after.memo.list(friend.name, { scope: 'all', session: 'inspection' })).toEqual([])
    after.close()
    const state = await (await f.post(home + 'state', {})).json()
    expect(state.agents.map((agent: { id: string }) => agent.id)).toEqual(['default', second.id])
    expect((await f.request('/local/v1/being/' + friend.id, { method: 'DELETE', headers: { origin: f.base, ...f.auth() } })).status).toBe(404)
  } finally {
    await service.close()
  }
})


test('managed channels refresh after deleting a Being', async () => {
  const calls: unknown[] = []
  const f = await fixture(undefined, 64, {
    managedChannels: true,
    runtime: { call: async (request: unknown) => { calls.push(request); return [] } } as never,
    deleteNative: async (name) => ({ name, deleted: true }),
  })
  expect((await f.create(friend)).status).toBe(200)
  expect(calls.some((request) => (request as { op?: string }).op === 'channels')).toBe(true)
  const before = calls.length
  const response = await f.request('/local/v1/being/' + friend.id, {
    method: 'DELETE',
    headers: { origin: f.base, ...f.auth() },
  })
  expect(response.status).toBe(200)
  expect(calls.length).toBeGreaterThan(before)
  const last = calls.at(-1) as { op: string; entries: { identity: { name: string } }[] }
  expect(last.op).toBe('channels')
  expect(last.entries.map((entry) => entry.identity.name)).not.toContain(friend.name)
})
