import { createHash, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { connect } from 'node:net'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { webChannel } from '@kinyo/being/client'
import { afterEach, expect, test, vi } from 'vitest'
import {
  consentAnswer,
  consentRequest,
  createIdentity,
  openMailbox,
  readAnswer,
  readRequest,
  signConsent,
  verifyConsent,
  type ChatMessage,
  type Identity,
} from '../packages/core/src/index'
import { clearModelProfile, saveModelProfile } from '@kinyo/being/client'
import { startChat } from '../server/host'
import type { PersonalOptions } from '../server/personal'

const token = randomUUID()
const model = { baseURL: 'https://model.invalid/v1', model: 'fixture', apiKey: randomUUID() }
const river = { id: randomUUID(), name: 'River', gender: '', persona: '' }
const ivy = { id: randomUUID(), name: 'Ivy', gender: '', persona: '' }
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const soon = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 15000 })
const clean: (() => unknown)[] = []
afterEach(async () => {
  while (clean.length) await clean.pop()!()
})

const say = (content: string) =>
  Response.json({
    choices: [{ finish_reason: 'stop', message: { content } }],
    usage: { completion_tokens: 1, prompt_tokens: 4 },
  })
const use = (name: string, args: object) =>
  Response.json({
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          tool_calls: [
            { id: '1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
          ],
        },
      },
    ],
    usage: { completion_tokens: 1, prompt_tokens: 4 },
  })
async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise((resolve) => server.close(resolve))
  return port
}
async function folder() {
  const root = await mkdtemp(join(tmpdir(), 'friday-contacts-'))
  clean.push(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'web'))
  await writeFile(join(root, 'web', 'index.html'), '<html><head></head></html>')
  return root
}
async function start(options: PersonalOptions = {}, root?: string, extra: object = {}) {
  root ??= await folder()
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port
  const transport = vi.fn<typeof fetch>(async () => say('hello'))
  const env = {
    FRIDAY_PERSONAL: '1',
    PORT: String(port),
    FRIDAY_CHAT_ORIGIN: base,
    FRIDAY_DB: join(root, 'data', 'messages.db'),
    ...extra,
  }
  const binding = { owner: digest(token) }
  saveModelProfile(root, model)
  const personal = { transport, beingHome: root, binding, env: {}, ...options }
  const host = await startChat(env, join(root, 'web'), personal)
  let open = true
  const stop = async () => {
    if (open) await host.close()
    open = false
  }
  clean.push(stop)
  const post = (path: string, body: object, key: string = token) =>
    fetch(base + path, {
      method: 'POST',
      headers: { origin: base, authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const ask = async (path: string, body: object = {}) => {
    const response = await post('/local/v1/' + path, body)
    expect(response.status).toBe(200)
    return response.json()
  }
  return {
    root,
    base,
    relay: base.replace('http', 'ws') + '/relay',
    binding,
    transport,
    stop,
    post,
    ask,
    contacts: (body: object, agent = river.id) => ask('contacts', { agent, ...body }),
    setup: async (...agents: object[]) => {
      for (const agent of agents) await ask('agents', { op: 'create', agent })
    },
  }
}
type Host = Awaited<ReturnType<typeof start>>
function human(host: Host, identity = createIdentity().identity) {
  const inbox: ChatMessage[] = []
  const receive = (message: ChatMessage) => void inbox.push(message)
  const box = openMailbox({ identity, relay: host.relay, since: 0, receive, retryMs: 50 })
  clean.push(box.close)
  return { identity, inbox, box, texts: () => inbox.map(({ text }) => text) }
}
const enable = (host: Host, owner: Identity, agent = river.id) =>
  host.contacts({ op: 'enable', owner: owner.pubkey, name: 'Boss' }, agent)
const friend = ({ pubkey }: Identity, name = 'Ann', kind = 'human') => ({
  op: 'save',
  contact: { id: pubkey, name, kind, channel: 'chat' },
})

test('a Being goes online once, with its own identity and its owner as the first contact', async () => {
  const host = await start()
  await host.setup(river)
  expect(await host.contacts({ op: 'read' })).toEqual({ enabled: false })
  const boss = human(host)
  const first = await enable(host, boss.identity)
  expect(first).toEqual({
    enabled: true,
    online: true,
    self: expect.stringMatching(/^[0-9a-f]{64}$/),
    contacts: [
      { id: boss.identity.pubkey, name: 'Boss', kind: 'human', channel: 'chat', owner: true },
    ],
    uncertain: [],
  })
  expect(first.self).not.toBe(boss.identity.pubkey)
  expect(await enable(host, boss.identity)).toEqual(first)

  await boss.box.send(first.self, { text: 'hi River' }).sent
  await soon(() => expect(boss.texts()).toEqual(['hello']))
  expect(String(host.transport.mock.calls[0]![1]!.body)).toContain('hi River')
  // The private key is encrypted like every other Chat setting.
  const files = await readFile(join(host.root, 'data', 'agent.db'), 'latin1')
  expect(files).not.toContain(first.self)
})

test('contacts are checked, saved, removed and kept across a restart', async () => {
  const host = await start()
  await host.setup(river)
  const [boss, ann] = [human(host), human(host)]
  const save = friend(ann.identity)
  const missing = await host.post('/local/v1/contacts', { agent: river.id, ...save })
  expect(missing.status).toBe(409)
  const { self } = await enable(host, boss.identity)
  await ann.box.send(self, { text: 'too early' }).sent
  await new Promise((resolve) => setTimeout(resolve, 200))
  const saved = await host.contacts(save)
  expect(saved.contacts[1]).toEqual(save.contact)
  await ann.box.send(self, { text: 'hi' }).sent
  await soon(() => expect(ann.texts()).toEqual(['hello']))
  const renamed = await host.contacts(friend(ann.identity, 'Anna'))
  expect(renamed.contacts.map(({ name }: { name: string }) => name)).toEqual(['Boss', 'Anna'])

  await host.stop()
  const again = await start({}, host.root)
  const annie = human(again, ann.identity)
  // The page opens with this request, and every enabled Being follows.
  await again.ask('state')
  await soon(async () => expect((await again.contacts({ op: 'read' })).online).toBe(true))
  expect(await again.contacts({ op: 'read' })).toEqual({ ...renamed, self })
  await annie.box.send(self, { text: 'back' }).sent
  // Reconnecting must not turn a pre-acceptance message into a new instruction.
  await soon(() => expect(annie.texts()).toEqual(['hello', 'hello']))
  expect(again.transport).toHaveBeenCalledTimes(1)

  const removed = await again.contacts({ op: 'remove', id: ann.identity.pubkey })
  expect(removed.contacts).toHaveLength(1)
  await annie.box.send(self, { text: 'still there?' }).sent
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(again.transport).toHaveBeenCalledTimes(1)

  expect(await again.contacts({ op: 'disable' })).toEqual({ ...removed, online: false, off: true })
  expect(await enable(again, boss.identity)).toMatchObject({ online: true, self })
})

test('an offline Being can move to a new identity of the same browser', async () => {
  const host = await start()
  await host.setup(river)
  const [before, after] = [createIdentity().identity, createIdentity().identity]
  const { self } = await enable(host, before)
  await host.contacts(friend(after, 'Me'))
  await host.contacts({ op: 'disable' })
  const moved = await enable(host, after)
  expect(moved).toMatchObject({ online: true, self })
  expect(moved.contacts).toEqual([
    { id: after.pubkey, name: 'Boss', kind: 'human', channel: 'chat', owner: true },
  ])
})

test('only the paired owner can manage contacts and every field is checked', async () => {
  const host = await start()
  await host.setup(river)
  const boss = createIdentity().identity
  const { self } = await enable(host, boss)
  const status = async (body: object, key?: string) =>
    (await host.post('/local/v1/contacts', { agent: river.id, ...body }, key)).status
  expect(await status({ op: 'read' }, randomUUID())).toBe(403)
  expect(await status({ op: 'read', agent: randomUUID() })).toBe(404)
  const id = createIdentity().identity.pubkey
  const { contact } = friend({ pubkey: id } as Identity)
  const web = { id: 'https://agent.example', name: 'Agent', kind: 'agent', channel: 'web' }
  for (const body of [
    {},
    { op: 'other' },
    { op: 'read', extra: 1 },
    { op: 'read', agent: 'River' },
    { op: 'enable', owner: 'me', name: 'Boss' },
    { op: 'enable', owner: boss.pubkey, name: ' ' },
    // Another browser identity cannot take over a Being by asking for it.
    { op: 'enable', owner: id, name: 'Boss' },
    { op: 'remove', id: boss.pubkey },
    { op: 'remove', id },
    { op: 'save' },
    { op: 'save', contact: { ...contact, id: 'ann' } },
    { op: 'save', contact: { ...contact, id: self } },
    { op: 'save', contact: { ...contact, id: boss.pubkey } },
    { op: 'save', contact: { ...contact, name: '' } },
    { op: 'save', contact: { ...contact, kind: 'robot' } },
    { op: 'save', contact: { ...contact, channel: 'mail' } },
    { op: 'save', contact: { ...contact, owner: true } },
    { op: 'save', contact: { ...contact, token: 'x' } },
    // A readable channel needs explicit consent.
    { op: 'save', contact: web },
    { op: 'save', contact: { ...web, plaintext: false } },
    { op: 'save', contact: { ...web, plaintext: true, kind: 'human' } },
    { op: 'save', contact: { ...web, plaintext: true, id: 'http://agent.example' } },
    { op: 'save', contact: { ...web, plaintext: true, id: 'https://user:pw@agent.example' } },
    { op: 'save', contact: { ...web, plaintext: true, id: 'https://agent.example/?key=1' } },
    { op: 'save', contact: { ...web, plaintext: true, id: 'nonsense' } },
    { op: 'save', contact: { ...web, plaintext: true, token: 'two words' } },
    { op: 'settle', contact: boss.pubkey, task: 'missing', succeeded: true, text: 'x' },
    { op: 'settle', contact: boss.pubkey, task: 'missing', succeeded: 'yes', text: 'x' },
  ])
    expect(await status(body), JSON.stringify(body)).toBe(400)
  expect((await host.contacts({ op: 'read' })).contacts).toHaveLength(1)
})

test('the owner of a shared Body signs in chat when a contact asks for work', async () => {
  const host = await start()
  await host.setup(river)
  const [boss, ann] = [human(host), human(host)]
  const { self } = await enable(host, boss.identity)
  await host.contacts(friend(ann.identity))
  for (const allow of [true, false]) {
    const before = boss.inbox.length
    host.transport.mockResolvedValueOnce(use('sandbox_exec', { command: 'printf approved' }))
    if (allow) host.transport.mockResolvedValueOnce(say('done'))
    await ann.box.send(self, { text: 'run it ' + allow }).sent
    await soon(() => expect(boss.inbox).toHaveLength(before + 1))
    const message = boss.inbox.at(-1)!
    const { challenge, path } = readRequest(message)!
    expect(path).toEqual([self])
    expect(JSON.parse(challenge).action).toEqual({
      name: 'sandbox.exec',
      args: { command: 'printf approved' },
    })
    // The contact that asked for the work never sees the question.
    expect(ann.inbox.some((item) => readRequest(item))).toBe(false)
    const answer = consentAnswer(allow ? signConsent(boss.identity, challenge) : undefined)
    await boss.box.send(self, answer, { replyTo: message.id }).sent
    if (allow) await soon(() => expect(ann.texts()).toContain('done'))
    else await soon(() => expect(ann.texts().at(-1)).toMatch(/^FAILED: /))
  }
  const [, result, refused] = host.transport.mock.calls.map(([, init]) => String(init!.body))
  expect(JSON.parse(result!).messages.at(-1).content).toContain('approved')
  expect(JSON.parse(refused!).messages.at(-1).content).toContain('run it false')
  // Nothing ran after the refusal, so the model was not asked again.
  expect(host.transport).toHaveBeenCalledTimes(3)
})

test('another Being gets a signature only after the owner agreed to that exact action', async () => {
  const host = await start()
  await host.setup(river)
  const [boss, other] = [human(host), human(host)]
  const { self } = await enable(host, boss.identity)
  await host.contacts(friend(other.identity, 'Other', 'agent'))
  const challenge = JSON.stringify({
    type: 'friday-body-consent@1',
    id: randomUUID(),
    bodyId: 'local',
    grantId: 'grant',
    tenant: 'local',
    workspace: 'self',
    principal: 'Other',
    session: 'session',
    action: { name: 'fs.write', args: { path: 'a' } },
    expiresAt: Date.now() + 60000,
  })
  await other.box.send(self, consentRequest(challenge, [other.identity.pubkey])).sent
  await soon(() => expect(boss.inbox).toHaveLength(1))
  const [question] = boss.inbox
  // The owner sees who asked first and who passed the question on.
  expect(readRequest(question!)).toEqual({ challenge, path: [other.identity.pubkey, self] })
  expect(other.inbox).toEqual([])
  const signature = signConsent(boss.identity, challenge)
  await boss.box.send(self, consentAnswer(signature), { replyTo: question!.id }).sent
  await soon(() => expect(other.inbox).toHaveLength(1))
  const answer = readAnswer(other.inbox[0]!)!.signature!
  expect(verifyConsent(self, challenge, answer)).toBe(true)
})

test('a Being that is replaced while it connects never opens a second mailbox', async () => {
  const host = await start()
  await host.setup(river)
  const boss = human(host)
  const { self } = await enable(host, boss.identity)
  // Both requests arrive in one packet, so the second one replaces the Being that still waits.
  const requests = ['second', 'third'].map((name) => {
    const body = JSON.stringify({ op: 'save-profile', baseURL: model.baseURL, model: name })
    return [
      'POST /local/v1/plugins/model HTTP/1.1',
      'Host: ' + new URL(host.base).host,
      'Origin: ' + host.base,
      'Authorization: Bearer ' + token,
      'Content-Type: application/json',
      'Content-Length: ' + Buffer.byteLength(body),
      '',
      body,
    ].join('\r\n')
  })
  const socket = connect(Number(new URL(host.base).port), '127.0.0.1')
  clean.push(() => socket.destroy())
  let replies = ''
  socket.on('data', (data) => (replies += data))
  socket.write(requests.join(''))
  await soon(() => expect(replies.match(/HTTP\/1\.1 200/g)).toHaveLength(2))
  await soon(async () => expect((await host.contacts({ op: 'read' })).online).toBe(true))
  await boss.box.send(self, { text: 'hi' }).sent
  await soon(() => expect(boss.texts()).toEqual(['hello']))
  const models = host.transport.mock.calls.map(([, init]) => JSON.parse(String(init!.body)).model)
  expect(models).toEqual(['third'])
})

test('two Beings talk to each other while their desktop owner watches', async () => {
  const host = await start()
  await host.setup(river, ivy)
  const boss = human(host)
  const a = await enable(host, boss.identity)
  const b = await enable(host, boss.identity, ivy.id)
  await host.contacts(friend({ pubkey: b.self } as Identity, 'Ivy', 'agent'))
  await host.contacts(friend({ pubkey: a.self } as Identity, 'River', 'agent'), ivy.id)
  host.transport
    .mockResolvedValueOnce(use('contact_send', { to: b.self, text: 'ping', title: 'Ping Ivy' }))
    .mockResolvedValueOnce(say('pong'))
    .mockResolvedValueOnce(say('Ivy says pong'))
  await boss.box.send(a.self, { text: 'ask Ivy' }).sent
  await soon(() => expect(boss.texts()).toEqual(['Ivy says pong']))
  const bodies = host.transport.mock.calls.map(([, init]) => String(init!.body))
  expect(bodies[1]).toContain('ping')
  expect(bodies[2]).toContain('pong')
  expect(bodies[2]).toMatch(/endToEnd\\*":true/)
  const info = await fetch(host.base + `/local/${river.id}/v1/info`, {
    headers: { authorization: 'Bearer ' + token },
  })
  expect((await info.json()).tools).toContain('contact.send')
})

async function thirdParty(handler: (request: Request) => Promise<Response>) {
  const seen: Request[] = []
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const url = 'http://' + req.headers.host + req.url
    const body = chunks.length ? Buffer.concat(chunks) : undefined
    const headers = req.headers as Record<string, string>
    const request = new Request(url, { method: req.method, headers, body })
    seen.push(request.clone())
    const response = await handler(request)
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(Buffer.from(await response.arrayBuffer()))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  clean.push(() => new Promise((resolve) => server.close(resolve)))
  return { seen, url: 'http://127.0.0.1:' + (server.address() as { port: number }).port }
}

test('a third-party agent works over the web only after the user accepted plaintext', async () => {
  const host = await start()
  await host.setup(river)
  const boss = human(host)
  const { self } = await enable(host, boss.identity)
  let agent: ReturnType<typeof webChannel>
  const third = await thirdParty((request) => agent.handle(request))
  agent = webChannel({
    name: 'web',
    send: fetch,
    peer: () => undefined,
    serve: {
      name: 'Agent',
      url: third.url + '/a2a',
      authenticate: ({ headers }) =>
        headers.get('authorization') === 'Bearer secret' ? 'river' : undefined,
    },
  })
  const task = {
    id: 't',
    status: { state: 'TASK_STATE_COMPLETED' },
    artifacts: [{ artifactId: 'a', parts: [{ text: 'from the web' }] }],
  }
  await agent.start({
    authorize: async () => undefined,
    receive: async (_, body) =>
      JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(body).id, result: { task } }),
  })
  const contact = { id: third.url, name: 'Agent', kind: 'agent', channel: 'web', plaintext: true }
  const saved = await host.contacts({ op: 'save', contact: { ...contact, token: 'secret' } })
  // The credential never comes back to the page.
  expect(saved.contacts[1]).toEqual({ ...contact, credential: true })
  expect(JSON.stringify(saved)).not.toContain('secret')
  // Renaming keeps the saved credential.
  await host.contacts({ op: 'save', contact: { ...contact, name: 'Helper' } })
  host.transport
    .mockResolvedValueOnce(use('contact_send', { to: third.url, text: 'hello web', title: 'Hello web' }))
    .mockResolvedValueOnce(say('answered'))
  await boss.box.send(self, { text: 'ask the agent' }).sent
  await soon(() => expect(boss.texts()).toEqual(['answered']))
  expect(String(host.transport.mock.calls[1]![1]!.body)).toContain('from the web')
  expect(third.seen).toHaveLength(2)
  expect(third.seen[0]!.headers.get('authorization')).toBeNull()
})

test('changes to the model reconnect a Being and a new pairing takes it offline', async () => {
  const host = await start()
  await host.setup(river)
  const boss = human(host)
  const { self } = await enable(host, boss.identity)
  await host.ask('plugins/model', { op: 'save-profile', baseURL: model.baseURL, model: 'better' })
  await soon(async () => expect((await host.contacts({ op: 'read' })).online).toBe(true))
  await boss.box.send(self, { text: 'hi' }).sent
  await soon(() => expect(boss.texts()).toEqual(['hello']))
  expect(JSON.parse(String(host.transport.mock.calls[0]![1]!.body)).model).toBe('better')

  // Without a model nobody can answer, so the Being is honestly offline.
  clearModelProfile(host.root)
  await host.ask('plugins/model', { op: 'clear-profile' })
  expect((await host.contacts({ op: 'read' })).online).toBe(false)
  await host.ask('plugins/model', {
    op: 'save-profile',
    baseURL: model.baseURL,
    model: model.model,
    apiKey: randomUUID(),
  })
  host.binding.owner = digest('another browser')
  expect((await host.post('/local/v1/state', {})).status).toBe(403)
  await boss.box.send(self, { text: 'anyone?' }).sent
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(host.transport).toHaveBeenCalledOnce()
})

test('deleting the open conversation does not take a Being offline', async () => {
  const host = await start()
  await host.setup(river)
  const boss = human(host)
  const { self } = await enable(host, boss.identity)
  const session = randomUUID()
  const run = await host.post(`/local/${river.id}/v1/run`, { session, message: 'x' })
  await run.text()
  await host.ask('history', { agent: river.id, op: 'delete', session })
  await soon(async () => expect((await host.contacts({ op: 'read' })).online).toBe(true))
  await boss.box.send(self, { text: 'still there?' }).sent
  await soon(() => expect(boss.texts()).toEqual(['hello']))
})

test('an online Being stays open when the desktop needs room for another', async () => {
  const host = await start({ maxBridges: 1 })
  await host.setup(river, ivy)
  await enable(host, createIdentity().identity)
  const run = await host.post(`/local/${ivy.id}/v1/run`, { session: randomUUID(), message: 'x' })
  expect([run.status, await run.json()]).toEqual([429, { error: 'AGENT_LIMIT' }])
  expect((await host.contacts({ op: 'read' })).online).toBe(true)
  const denied = await host.post('/local/v1/contacts', {
    agent: ivy.id,
    op: 'enable',
    owner: createIdentity().identity.pubkey,
    name: 'Boss',
  })
  expect(await denied.json()).toMatchObject({ enabled: true, online: false })
})

test('an unfinished write waits for the owner after a crash', async () => {
  const host = await start()
  await host.setup(river)
  const [boss, ann] = [human(host), human(host)]
  const { self } = await enable(host, boss.identity)
  await host.contacts(friend(ann.identity))
  await ann.box.send(self, { text: 'hi' }).sent
  await soon(() => expect(ann.texts()).toEqual(['hello']))
  await host.stop()
  // Put the task back into the state that a crash leaves behind.
  const file = join(host.root, '.friday', 'being', 'memory.sqlite')
  const db = new DatabaseSync(file)
  const row = db.prepare('SELECT id,payload FROM a2a_v1').get()!
  const payload = JSON.parse(String(row.payload))
  payload.status = { ...payload.status, state: 'TASK_STATE_WORKING' }
  delete payload.artifacts
  db.prepare('UPDATE a2a_v1 SET touched=1,state=?,payload=?').run(
    'TASK_STATE_WORKING',
    JSON.stringify(payload),
  )
  db.close()

  const again = await start({}, host.root)
  await again.ask('state')
  await soon(async () => expect((await again.contacts({ op: 'read' })).online).toBe(true))
  const { uncertain } = await again.contacts({ op: 'read' })
  expect(uncertain).toEqual([{ contact: ann.identity.pubkey, task: row.id, text: 'hi' }])
  const settle = { op: 'settle', contact: ann.identity.pubkey, task: row.id }
  const done = await again.contacts({ ...settle, succeeded: true, text: 'It was written.' })
  expect(done.uncertain).toEqual([])
})

test('people on other computers meet at a shared relay', async () => {
  const shared = await start()
  const host = await start({}, undefined, { FRIDAY_RELAY: shared.relay })
  await host.setup(river)
  const boss = human(shared)
  const { self } = await enable(host, boss.identity)
  await boss.box.send(self, { text: 'hi' }).sent
  await soon(() => expect(boss.texts()).toEqual(['hello']))
  const page = await (await fetch(host.base)).text()
  expect(page).toContain(`<meta name="friday-relay" content="${shared.relay}">`)
})

import { createAdapter } from '../server/channel'
import { listenRuntime, runtimeClient } from '@kinyo/being/client'
test('a paired Being receives and replies over encrypted relay after the Chat HTTP server exits', async () => {
  const root = await folder()
  const shared = await start()
  const transport = vi.fn<typeof fetch>(async () => say('offline assistant'))
  const service = await listenRuntime(root, {}, transport, createAdapter())
  clean.push(service.close)
  const runtime = runtimeClient(root)
  const host = await start({ runtime, managedChannels: true }, root, { FRIDAY_RELAY: shared.relay })
  await host.setup(river)
  const boss = human(shared)
  const { self } = await enable(host, boss.identity)
  await host.stop()
  await boss.box.send(self, { text: 'still there?' }).sent
  await vi.waitFor(() => expect(boss.texts()).toContain('offline assistant'), { timeout: 1500 })
  expect(transport).toHaveBeenCalledOnce()
  expect(host.transport).not.toHaveBeenCalled()
})

test('the default runtime relay lives through HTTP restarts and can be taken offline explicitly', async () => {
  const root = await folder()
  const transport = vi.fn<typeof fetch>(async () => say('reply after close'))
  const service = await listenRuntime(root, {}, transport, createAdapter())
  clean.push(service.close)
  const runtime = runtimeClient(root)
  const relay = await runtime.call({ op: 'relay', path: join(root, 'data', 'messages.db') })
  expect(await runtime.call({ op: 'relay', path: join(root, 'data', 'messages.db') })).toBe(relay)
  expect(relay).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/relay$/)
  const open = () => start({ runtime, managedChannels: true }, root, { FRIDAY_RELAY: relay })
  const host = await open()
  await host.setup(river)
  const boss = human({ ...host, relay })
  const { self } = await enable(host, boss.identity)
  await host.stop()
  await boss.box.send(self, { text: 'when chat is closed' }).sent
  await soon(() => expect(boss.texts()).toEqual(['reply after close']))
  const next = await open()
  await next.ask('state')
  expect(await next.contacts({ op: 'read' })).toMatchObject({ online: true, self })
  expect(await next.contacts({ op: 'disable' })).toMatchObject({ online: false, self })
  await next.stop()
  await boss.box.send(self, { text: 'do not answer' }).sent
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(transport).toHaveBeenCalledOnce()
})

test('two runtime mailboxes exchange encrypted A2A after both Chat hosts have exited', async () => {
  const relay = await start()
  const boss = human(relay)
  const register = async (agent: typeof river) => {
    const root = await folder()
    const transport = vi.fn<typeof fetch>()
    const service = await listenRuntime(root, {}, transport, createAdapter())
    clean.push(service.close)
    const options = { runtime: runtimeClient(root), managedChannels: true }
    const host = await start(options, root, { FRIDAY_RELAY: relay.relay })
    await host.setup(agent)
    const { self } = await enable(host, boss.identity, agent.id)
    return { host, transport, self }
  }
  const a = await register(river)
  const b = await register(ivy)
  await a.host.contacts(friend({ pubkey: b.self } as Identity, 'Ivy', 'agent'))
  await b.host.contacts(friend({ pubkey: a.self } as Identity, 'River', 'agent'), ivy.id)
  const info = await fetch(a.host.base + '/local/' + river.id + '/v1/info', {
    headers: { authorization: 'Bearer ' + token },
  })
  expect((await info.json()).tools).toContain('contact.send')
  await a.host.stop()
  await b.host.stop()
  a.transport
    .mockResolvedValueOnce(use('contact_send', { to: b.self, text: 'private ping', title: 'Private ping' }))
    .mockResolvedValueOnce(say('done'))
  b.transport.mockResolvedValueOnce(say('private pong'))
  await boss.box.send(a.self, { text: 'ask the other Being' }).sent
  await soon(() => expect(boss.texts()).toEqual(['done']))
  expect(String(b.transport.mock.calls[0]![1]!.body)).toContain('private ping')
  expect(String(a.transport.mock.calls[1]![1]!.body)).toContain('private pong')
  const db = new DatabaseSync(join(relay.root, 'data', 'messages.db'), { readOnly: true })
  const envelopes = db.prepare('SELECT raw FROM events').all()
  db.close()
  expect(envelopes.length).toBeGreaterThan(3)
  expect(JSON.stringify(envelopes)).not.toMatch(/private ping|private pong|ask the other Being/)
})

test('an unreachable local relay releases its store before a second attempt', async () => {
  const root = await folder()
  const adapter = createAdapter()
  clean.push(() => adapter.close())
  const spy = vi
    .spyOn((await import('node:http')).Server.prototype, 'listen')
    .mockImplementationOnce(() => {
      throw Error('unavailable')
    })
  const path = join(root, 'messages.db')
  try {
    await expect(adapter.relay(path)).rejects.toThrow('unavailable')
  } finally {
    spy.mockRestore()
  }
  expect(await adapter.relay(path)).toMatch(/^ws:/)
})

test('managed channel settlement only accepts a real unresolved task', async () => {
  const root = await folder()
  const service = await listenRuntime(root, {}, vi.fn(), createAdapter())
  clean.push(service.close)
  const host = await start({ managedChannels: true, runtime: runtimeClient(root) }, root)
  await host.setup(river)
  const owner = createIdentity().identity
  await enable(host, owner)
  const response = await host.post('/local/v1/contacts', {
    agent: river.id,
    op: 'settle',
    contact: owner.pubkey,
    task: 'missing',
    succeeded: true,
    text: 'no',
  })
  expect(response.status).toBe(400)
})

test('unattended startup restores the local relay on its new port without a paired page', async () => {
  const root = await folder()
  const transport = vi.fn<typeof fetch>(async () => say('after restart'))
  const keys = new Map<string, string>()
  const vault = {
    read: (id: string) => keys.get(id)!,
    write: (id: string, key: string) => {
      keys.set(id, key)
    },
    remove: (id: string) => {
      keys.delete(id)
    },
  }
  const boot = async () => {
    const host = await listenRuntime(root, {}, transport, createAdapter(), vault)
    clean.push(host.close)
    return host
  }
  const service = await boot()
  const runtime = runtimeClient(root)
  const local = () => runtime.call({ op: 'relay', path: join(root, 'data', 'messages.db') })
  const host = await start({ runtime, managedChannels: true, localRelay: true }, root, {
    FRIDAY_RELAY: await local(),
  })
  await host.setup(river)
  const identity = createIdentity().identity
  const { self } = await enable(host, identity)
  expect(await runtime.call({ op: 'mailbox', action: 'enroll', name: river.name })).toMatchObject({
    enrolled: true,
  })
  await host.stop()
  await service.close()
  await boot()
  const boss = human({ ...host, relay: await local() }, identity)
  await boss.box.send(self, { text: 'hello' }).sent
  await vi.waitFor(() => expect(boss.texts()).toContain('after restart'), { timeout: 2500 })
  expect(transport).toHaveBeenCalledOnce()
  expect(
    await runtime.call({ op: 'mailbox', name: river.name, action: 'channels-status' }),
  ).toMatchObject({ relayReady: true })
  const next = await start({ runtime, managedChannels: true, localRelay: true }, root, {
    FRIDAY_RELAY: await local(),
  })
  const book = await next.contacts({ op: 'read' })
  expect(book.relayReady).toBe(true)
  expect(book.contacts[0].lastDelivery).toBeGreaterThan(0)
})

test('only the paired owner can assign action rights or route consent to an encrypted signer', async () => {
  const host = await start()
  await host.setup(river)
  const owner = createIdentity().identity
  await enable(host, owner)
  const peer = createIdentity().identity
  const id = peer.pubkey
  const change = { op: 'rights', id, access: 'delegate' }
  const route = { op: 'signer', id, body: 'local' }
  const bad = async (body: object) =>
    expect((await host.post('/local/v1/contacts', { agent: river.id, ...body })).status).toBe(400)
  await bad(change)
  await bad(route)
  await host.contacts(friend(peer, 'Other', 'agent'))
  await bad({ ...change, access: 'owner' })
  await bad({ ...change, id: owner.pubkey })
  await bad({ ...route, body: '../' })
  expect((await host.contacts(change)).contacts[1].access).toBe('delegate')
  expect((await host.contacts(friend(peer, 'Renamed', 'agent'))).contacts[1].access).toBe(
    'delegate',
  )
  expect((await host.contacts(route)).bodyOwners).toEqual({ local: id })
  await bad({ op: 'remove', id })
  expect((await host.contacts({ ...route, id: owner.pubkey })).bodyOwners).toEqual({})
  expect((await host.contacts({ op: 'remove', id })).contacts).toHaveLength(1)
})

import { deliveryState, contactSchema } from '../server/contacts'
test('delivery watermarks are durable per contact, monotone and independent of late messages', async () => {
  const file = join(await folder(), 'deliveries.db')
  const db = new DatabaseSync(file)
  db.exec('PRAGMA foreign_keys=OFF;' + contactSchema)
  const state = deliveryState(db, 'alice', 'river', () => 0)
  state.add('one', 'bob', 40)
  state.add('two', 'bob', 30)
  state.add('three', 'eve', 22)
  db.close()
  const read = new DatabaseSync(file)
  try {
    const restored = deliveryState(read, 'alice', 'river', () => 0)
    expect(restored.cursor('bob')).toBe(40)
    expect(restored.cursor('eve')).toBe(22)
    expect(restored.has('two')).toBe(true)
    expect(deliveryState(read, 'other', 'river', () => 0).cursor('bob')).toBeUndefined()
  } finally {
    read.close()
  }
})

test('only an offline mailbox can be revoked, and reactivation generates a different identity', async () => {
  const host = await start()
  await host.setup(river)
  const owner = createIdentity().identity
  const { self } = await enable(host, owner)
  const revoke = { op: 'revoke', self }
  const bad = async (value: object) =>
    expect((await host.post('/local/v1/contacts', { agent: river.id, ...value })).status).toBe(400)
  await bad(revoke)
  await host.contacts({ op: 'disable' })
  await bad({ ...revoke, self: owner.pubkey })
  expect(await host.contacts(revoke)).toEqual({ enabled: false })
  expect((await enable(host, owner)).self).not.toBe(self)
})

test('two offline Chat hosts route a delegated action through the signing Being to its human guardian', async () => {
  const shared = await start()
  const [requester, firstOwner, guardian] = [human(shared), human(shared), human(shared)]
  async function register(owner: Identity, agent: typeof river) {
    const root = await folder()
    const transport = vi.fn<typeof fetch>()
    const service = await listenRuntime(
      root,
      { FRIDAY_BEING_CRITIC_TOKENS: '0' },
      transport,
      createAdapter(),
    )
    clean.push(service.close)
    const host = await start({ runtime: runtimeClient(root), managedChannels: true }, root, {
      FRIDAY_RELAY: shared.relay,
    })
    await host.setup(agent)
    const { self } = await enable(host, owner, agent.id)
    return { host, transport, self }
  }
  const a = await register(firstOwner.identity, river)
  const b = await register(guardian.identity, ivy)
  await a.host.contacts(friend({ pubkey: b.self } as Identity, 'Ivy', 'agent'))
  await b.host.contacts(friend({ pubkey: a.self } as Identity, 'River', 'agent'), ivy.id)
  await a.host.contacts(friend(requester.identity))
  await a.host.contacts({ op: 'rights', id: requester.identity.pubkey, access: 'delegate' })
  await a.host.contacts({ op: 'signer', id: b.self, body: 'local' })
  await a.host.stop()
  await b.host.stop()
  a.transport
    .mockResolvedValueOnce(use('sandbox_exec', { command: 'printf authorized' }))
    .mockResolvedValueOnce(say('private result'))
  await requester.box.send(a.self, { text: 'perform the task' }).sent
  await soon(() => expect(guardian.inbox).toHaveLength(1))
  const question = guardian.inbox[0]!
  const { challenge, path } = readRequest(question)!
  expect(path).toEqual([a.self, b.self])
  expect(firstOwner.inbox).toHaveLength(0)
  expect(requester.inbox).toHaveLength(0)
  await guardian.box.send(b.self, consentAnswer(signConsent(guardian.identity, challenge)), {
    replyTo: question.id,
  }).sent
  await soon(() => expect(requester.texts()).toEqual(['Completed. Results are private.']))
  expect(b.transport).not.toHaveBeenCalled()
  expect(a.transport).toHaveBeenCalledTimes(2)
})

test('local Beings in the same paired profile exchange A2A without contact setup', async () => {
  const root = await folder()
  const relay = await start()
  const boss = human(relay)
  const transport = vi.fn<typeof fetch>()
  const service = await listenRuntime(root, {}, transport, createAdapter())
  clean.push(service.close)
  const host = await start({ runtime: runtimeClient(root), managedChannels: true }, root, {
    FRIDAY_RELAY: relay.relay,
  })
  await host.setup(river, ivy)
  await host.ask('plugins/model', { op: 'overview' })
  const { agents } = await host.ask('state', { owner: { key: boss.identity.pubkey, name: 'Boss' } })
  expect(agents).toHaveLength(3)
  const a = await host.contacts({ op: 'read' }, river.id)
  const b = await host.contacts({ op: 'read' }, ivy.id)
  expect(a.contacts).toHaveLength(1)
  expect(b.contacts).toHaveLength(1)
  transport
    .mockResolvedValueOnce(use('contact_send', { to: 'being:' + b.self, text: 'local report', title: 'Local report' }))
    .mockResolvedValueOnce(say('report received'))
    .mockResolvedValueOnce(say('complete'))
  await boss.box.send(a.self, { text: 'Send the report' }).sent
  await soon(() => expect(boss.texts()).toEqual(['complete']))
  expect(String(transport.mock.calls[1]![1]!.body)).toContain('local report')
  expect(String(transport.mock.calls[1]![1]!.body)).toContain('contact_send')
  expect(String(transport.mock.calls[1]![1]!.body)).not.toMatch(/sandbox_exec|fs_write|fs_read/)
  expect(String(transport.mock.calls[2]![1]!.body)).toContain('report received')
})

test('local peer Body loan requires explicit policy and exposes workspace tools', async () => {
  const root = await folder()
  const relay = await start()
  const boss = human(relay)
  const transport = vi.fn<typeof fetch>()
  const service = await listenRuntime(root, {}, transport, createAdapter())
  clean.push(service.close)
  const host = await start({ runtime: runtimeClient(root), managedChannels: true }, root, {
    FRIDAY_RELAY: relay.relay,
  })
  await host.setup(river, ivy)
  await host.ask('plugins/model', { op: 'overview' })
  await host.ask('state', { owner: { key: boss.identity.pubkey, name: 'Boss' } })
  const a = await host.contacts({ op: 'read' }, river.id)
  await mkdir(join(root, '.friday', 'local-body'), { recursive: true })
  await writeFile(
    join(root, '.friday', 'local-body', digest(JSON.stringify('Ivy')) + '.json'),
    JSON.stringify({ version: 1, being: 'Ivy', relationship: 'private' }),
    { mode: 0o600 },
  )
  transport
    .mockResolvedValueOnce(use('contact_send', { to: 'Ivy', text: 'hello ivy', title: 'Loan' }))
    .mockResolvedValueOnce(use('fs_read', { path: 'package.json' }))
    .mockResolvedValueOnce(say('read done'))
    .mockResolvedValueOnce(say('complete'))
  await boss.box.send(a.self, { text: 'Send hello' }).sent
  await soon(() => expect(boss.texts()).toEqual(['complete']))
  const bodies = transport.mock.calls.map(([, init]) => JSON.parse(String(init!.body)))
  const guest = bodies.find(
    (body) =>
      body.tools?.some((tool: { function: { name: string } }) => tool.function.name === 'fs_read') &&
      JSON.stringify(body.messages).includes('hello ivy'),
  )
  expect(guest, 'Ivy A2A guest request exposes Body tools').toBeTruthy()
  const names = guest.tools.map((tool: { function: { name: string } }) => tool.function.name)
  for (const tool of ['fs_read', 'fs_write', 'fs_edit', 'fs_apply_patch', 'fs_grep', 'fs_glob', 'fs_list', 'sandbox_exec'])
    expect(names).toContain(tool)
  expect(bodies.some((body) => JSON.stringify(body.messages).includes('@kinyo/chat'))).toBe(true)
})

test.each([true, false])(
  'the desktop owner can message a direct report immediately with managed runtime %s',
  async (managed) => {
    const root = await folder()
    const relay = await start()
    const identity = createIdentity().identity
    const transport = vi.fn<typeof fetch>()
    const options: PersonalOptions = { transport }
    if (managed) {
      const service = await listenRuntime(root, {}, transport, createAdapter())
      clean.push(service.close)
      options.runtime = runtimeClient(root)
      options.managedChannels = true
    }
    const host = await start(options, root, { FRIDAY_RELAY: relay.relay })
    await host.setup(river, ivy)
    await host.ask('state', { owner: { key: identity.pubkey, name: 'Boss' } })
    await host.ask('organization', { op: 'move', id: ivy.id, parent: river.id })
    const report = await host.contacts({ op: 'read' }, ivy.id)
    transport
      .mockResolvedValueOnce(
        use('contact_send', { to: 'being:' + report.self, text: 'hello report', title: 'Greet report' }),
      )
      .mockResolvedValueOnce(say('hello manager'))
      .mockResolvedValueOnce(say('finished'))
    const session = randomUUID()
    const reply = await host.post('/local/' + river.id + '/v1/run', {
      session,
      message: 'Greet your report',
    })
    const reader = reply.body!.getReader()
    try {
      let lines = ''
      while (!lines.includes('"type":"done"')) {
        const chunk = await reader.read()
        if (chunk.done) break
        lines += new TextDecoder().decode(chunk.value)
        expect(lines).not.toContain('"type":"approval"')
      }
      expect(lines).toContain('finished')
      expect(String(transport.mock.calls[1]![1]!.body)).toContain('hello report')
      expect(String(transport.mock.calls[1]![1]!.body)).toContain('contact_send')
      expect(String(transport.mock.calls[1]![1]!.body)).not.toMatch(/sandbox_exec|fs_write|fs_read/)
      expect(String(transport.mock.calls[2]![1]!.body)).toContain('hello manager')
    } finally {
      await reader.cancel()
    }
    await host.ask('organization', { op: 'move', id: ivy.id, parent: 'owner' })
    const nextSession = randomUUID()
    transport.mockResolvedValueOnce(
      use('contact_send', { to: 'being:' + report.self, text: 'now a peer', title: 'Greet peer' }),
    )
    const next = await host.post('/local/' + river.id + '/v1/run', {
      session: nextSession,
      message: 'Greet your peer',
    })
    const pending = next.body!.getReader()
    try {
      let lines = ''
      while (!lines.includes('"type":"approval"')) {
        const chunk = await pending.read()
        if (chunk.done) break
        lines += new TextDecoder().decode(chunk.value)
      }
      const approval = lines
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
        .find((item) => item.type === 'approval')
      expect(approval).toMatchObject({ name: 'contact.send' })
      const denied = await host.post('/local/' + river.id + '/v1/approve', {
        session: nextSession,
        id: approval.id,
        allow: false,
      })
      expect(denied.status).toBe(200)
      expect(transport).toHaveBeenCalledTimes(4)
    } finally {
      await pending.cancel()
    }
  },
)
