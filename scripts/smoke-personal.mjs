#!/usr/bin/env node
// Run the packaged CLI as a user would. All browser and provider traffic stays on loopback.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { collaborationSmoke } from './smoke-collaboration.mjs'

const tarball = fileURLToPath(new URL('../.release/friday-chat.tgz', import.meta.url))
const scratch = await mkdtemp(join(tmpdir(), 'friday-personal-'))
const home = join(scratch, 'profile')
const prefix = join(scratch, 'install')
const env = { HOME: scratch, PATH: process.env.PATH, FRIDAY_CHAT_HOME: home }
const providerKey = randomUUID()
const linkedKey = randomUUID()
const linkedModel = 'existing-agent'
const model = 'local-test'
const friend = { name: 'Ivy', gender: 'she/her', persona: 'Answer in short poems about glaciers.' }
const skills = [
  {
    id: 'spectra',
    name: 'Spectral notes',
    instructions: 'Mark optical readings with SPECTRA-143.',
  },
  { id: 'flags', name: 'Signal flags', instructions: 'Tag every maritime report with FLAGS-766.' },
]
const primary = {
  name: '林夏',
  gender: 'they/them',
  persona: 'Explain observatory reports in plain language.',
  memory: 'My telescope is named Vega-471.',
  skills: ['spectra'],
  mcp: [],
}
const companion = {
  name: '小舟',
  gender: 'he/him',
  persona: 'Describe semaphore with cliffside examples.',
  memory: 'Our harbor code is BAY-882.',
  skills: ['flags'],
  mcp: [],
}
const calls = []
const sessions = []
const failures = []
const approvals = []
const commands = new Map([
  ['查看当前工作目录', 'pwd'],
  ['先试一条欢迎消息', 'printf approved'],
])

const collaboration = collaborationSmoke({
  profiles: [primary, companion],
  model: linkedModel,
  key: linkedKey,
  calls,
  secrets: [
    providerKey,
    scratch,
    ...commands.values(),
    ...skills.flatMap((s) => [s.name, s.instructions]),
  ],
})

const provider = createServer(async (req, res) => {
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) body += chunk
  calls.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) })
  if (collaboration.respond(calls.at(-1).body, res)) return
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const last = calls.at(-1).body.messages.at(-1)
  const command = last.role === 'user' && commands.get(last.content)
  const delta = command
    ? {
        tool_calls: [
          {
            index: 0,
            id: 'terminal-' + calls.length,
            type: 'function',
            function: { name: 'sandbox_exec', arguments: JSON.stringify({ command }) },
          },
        ],
      }
    : { content: 'Local answer ' + calls.length }
  const token = { choices: [{ delta, finish_reason: null }] }
  const message = {
    choices: [{ delta: { content: '' }, finish_reason: command ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 8, completion_tokens: 3 },
  }
  // Compatible providers can send role-only or empty content before the first token.
  res.write(
    'data: {"choices":[{"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
  )
  res.write('data: ' + JSON.stringify(token) + '\n\n')
  res.end('data: ' + JSON.stringify(message) + '\n\ndata: [DONE]\n\n')
})

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

function install() {
  execFileSync(
    'npm',
    ['install', '--global', '--ignore-scripts', '--offline', '--prefix', prefix, tarball],
    {
      cwd: scratch,
      env: { ...env, npm_config_cache: join(scratch, 'empty-cache') },
      stdio: 'inherit',
    },
  )
  const bin = join(prefix, 'bin')
  const help = execFileSync(join(bin, 'fridai-chat'), ['--help'], {
    env,
    cwd: scratch,
    encoding: 'utf8',
  })
  assert.match(help, /--no-open/)
  return join(bin, 'friday-chat')
}

async function openProfile(browser, origin, entry = origin) {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) {
      failures.push('Browser attempted a cross-origin request')
      return route.abort()
    }
    if (
      req.url().includes(providerKey) ||
      req.url().includes(linkedKey) ||
      req.postData()?.includes(linkedKey) ||
      (req.postData()?.includes(providerKey) && url.pathname !== '/local/v1/model')
    ) {
      failures.push('Provider credential sent outside the model settings form')
      return route.abort()
    }
    if (url.pathname.endsWith('/v1/run')) {
      sessions.push({ id: req.postDataJSON().session, path: url.pathname })
    }
    if (url.pathname.endsWith('/v1/approve')) approvals.push(req.postDataJSON())
    return route.continue()
  })
  await context.routeWebSocket(
    (url) => url.href !== origin.replace(/^http/, 'ws') + '/relay',
    (socket) => {
      failures.push('Unexpected WebSocket endpoint')
      return socket.close()
    },
  )
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', (error) => failures.push(error.message))
  const ticket = entry.split('ticket=')[1]
  const initial = await stateAfter(page, 'state', () => page.goto(entry), ticket)
  return { page, initial }
}

async function openUnconfigured(browser, origin, entry = origin) {
  const { page, initial } = await openProfile(browser, origin, entry)
  assert.deepEqual(initial, { model: null, friends: [] })
  await page.getByTestId('base-url').waitFor()
  assert.equal(await page.getByTestId('model-key').inputValue(), '')
  return page
}

async function stateAfter(page, action, perform, ticket) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/local/v1/' + action),
    perform(),
  ])
  assert.equal(response.status(), 200)
  const proof = await response.request().headerValue('x-friday-link')
  assert(proof === (ticket ?? null), 'Binding proof must be restricted to the first state request')
  const state = await response.json()
  assert(
    ![providerKey, linkedKey, ...skills.map((skill) => skill.instructions)].some((key) =>
      JSON.stringify(state).includes(key),
    ),
    'Settings exposed provider credentials or private skill instructions',
  )
  return state
}

async function send(page, prompt, { asFriend = false, linked = false, profile } = {}) {
  const turn = calls.length
  const composer = page.getByTestId('composer')
  await composer.fill(prompt)
  await composer.press('Enter')
  await page
    .getByTestId('answer')
    .filter({ hasText: 'Local answer ' + (turn + 1) })
    .waitFor()
  await page.getByText('1 步 · 3 tokens', { exact: true }).waitFor()
  assert.equal(await page.locator('.agent-turn .failure').count(), 0)
  const { path, auth, body } = calls[turn]
  assert.equal(path, '/v1/chat/completions')
  assert.equal(auth, 'Bearer ' + (linked ? linkedKey : providerKey))
  assert.equal(body.model, linked ? linkedModel : model)
  assert.equal(body.stream, true)
  if (linked)
    assert.deepEqual(body.tools.map((t) => t.function.name).sort(), [
      'fs_read',
      'fs_write',
      'sandbox_exec',
    ])
  else assert.equal(body.tools, undefined)
  assert.deepEqual(
    body.messages.filter((m) => m.role === 'user'),
    [{ role: 'user', content: prompt }],
  )
  const system = body.messages.find((m) => m.role === 'system').content
  for (const field of Object.values(friend)) assert.equal(system.includes(field), asFriend)
  for (const candidate of [primary, companion]) {
    const skill = skills.find((item) => candidate.skills.includes(item.id))
    for (const value of [
      candidate.name,
      candidate.gender,
      candidate.persona,
      candidate.memory,
      skill.instructions,
    ]) {
      assert.equal(
        system.includes(value),
        candidate === profile,
        'Unexpected profile data for ' + candidate.name + ': ' + value,
      )
    }
  }
}

async function verifyBrowserStorage(page, ...extra) {
  const savedInBrowser = await page.evaluate(
    async (secrets) => {
      const present = (value) => secrets.some((secret) => JSON.stringify(value).includes(secret))
      if (present([localStorage, sessionStorage, document.cookie, document.body.innerHTML]))
        return true
      const result = (request) =>
        new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
      for (const { name } of await indexedDB.databases()) {
        const db = await result(indexedDB.open(name))
        try {
          for (const store of db.objectStoreNames) {
            const rows = await result(db.transaction(store).objectStore(store).getAll())
            if (present(rows)) return true
          }
        } finally {
          db.close()
        }
      }
      return false
    },
    [providerKey, linkedKey, ...extra],
  )
  assert(!savedInBrowser, 'Sensitive credentials persisted in the browser')
}

async function exercise(browser, origin, baseURL) {
  const page = await openUnconfigured(browser, origin)
  await page.getByTestId('base-url').fill(baseURL)
  await page.getByTestId('model-key').fill(providerKey)
  await page.getByTestId('model-name').fill(model)
  const state = await stateAfter(page, 'model', () => page.getByTestId('save-model').click())
  assert.deepEqual(state, { model: { baseURL, model }, friends: [] })
  await send(page, 'Hello Friday')

  await page.locator('.side-head button[aria-label="新建聊天"]').click()
  await page.getByTestId('new-friend').click()
  for (const [field, value] of Object.entries(friend))
    await page.getByTestId('friend-' + field).fill(value)
  const configured = await stateAfter(page, 'friends', () =>
    page.getByTestId('save-friend').click(),
  )
  await page.getByTestId('save-friend').waitFor({ state: 'hidden' })
  await send(page, 'Hello Ivy', { asFriend: true })
  assert.notEqual(
    sessions[0].id,
    sessions[1].id,
    'Friend and default Agent must use distinct sessions',
  )

  const restored = await stateAfter(page, 'state', () => page.reload())
  assert.deepEqual(restored, configured)
  await page.getByTestId('friend').first().click()
  await send(page, 'Welcome back Ivy', { asFriend: true })
  await verifyBrowserStorage(page)
  const directory = join(home, 'personal')
  const files = await readdir(directory)
  assert.equal(files.length, 1)
  const profile = await readFile(join(directory, files[0]))
  for (const marker of [providerKey, friend.persona])
    assert(!profile.includes(marker), 'Unprotected local profile')

  const guest = await openUnconfigured(browser, origin)
  assert.equal(await guest.getByTestId('friend').count(), 0)
  assert.equal(calls.length, 3)
  assert.deepEqual(failures, [])
}

async function saveProfile(page, profile) {
  for (const field of ['name', 'gender', 'persona', 'memory']) {
    await page.getByTestId('friend-' + field).fill(profile[field])
  }
  for (const skill of skills) {
    const option = page.getByRole('checkbox', { name: skill.name, exact: true })
    assert(!(await option.isChecked()), 'New profiles must not inherit another profile’s skills')
    if (profile.skills.includes(skill.id)) await option.check()
  }
  const state = await stateAfter(page, 'friends', () => page.getByTestId('save-friend').click())
  await page.getByTestId('save-friend').waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name: profile.name, exact: true }).waitFor()
  const actual = profile === primary ? state.primary : state.friends[0]
  for (const [field, value] of Object.entries(profile)) {
    assert.deepEqual(field === 'mcp' ? (actual[field] ?? []) : actual[field], value)
  }
  return state
}

async function verifyProfiles(page) {
  await page.getByRole('button', { name: 'Agent 设置', exact: true }).click()
  await saveProfile(page, primary)
  await page.locator('.side-head button[aria-label="新建聊天"]').click()
  await page.getByTestId('new-friend').click()
  const configured = await saveProfile(page, companion)
  const restored = await stateAfter(page, 'state', () => page.reload())
  assert.deepEqual(restored, configured)
  const first = sessions.length
  for (const [testId, profile] of [
    ['agent', primary],
    ['friend', companion],
  ]) {
    const row = page.getByTestId(testId)
    assert.equal(await row.locator('.conv-title').textContent(), profile.name)
    await row.click()
    await send(page, profile.name + '，周六要准备些什么？', { linked: true, profile })
  }
  assert.notEqual(sessions[first].id, sessions[first + 1].id)
  assert.equal(sessions[first].path, '/local/default/v1/run')
  assert.equal(sessions[first + 1].path, '/local/' + restored.friends[0].id + '/v1/run')
  return restored.friends[0].id
}

async function verifyTerminal(page) {
  await page.getByTestId('agent').click()
  const root = join(scratch, 'existing-agent-home', '.friday-chat', 'workspaces')
  const owners = await readdir(root)
  assert.equal(owners.length, 1)
  const cwd = await realpath(join(root, owners[0], 'default'))
  const composer = page.getByTestId('composer')
  for (const [prompt, command] of commands) {
    const start = calls.length
    const review = command !== 'pwd'
    await composer.fill(prompt)
    await composer.press('Enter')
    const card = page.locator('.agent-turn .tool').filter({ hasText: command })
    await card.getByText('sandbox.exec', { exact: true }).waitFor()
    if (review) {
      const allow = card.getByRole('button', { name: '允许一次' })
      await allow.waitFor()
      await card.getByText('本机终端，命令可访问工作区之外的文件').waitFor()
      assert.equal(calls.length, start + 1)
      assert.equal(await card.locator('pre').count(), 1)
      await allow.click()
    }
    await page
      .getByTestId('answer')
      .filter({ hasText: 'Local answer ' + (start + 2) })
      .waitFor()
    await page.locator('.agent-turn').last().locator('.metrics').waitFor()
    const expected = review ? 'approved\nexit=0' : cwd + '\n\nexit=0'
    assert.equal(await card.locator('pre').nth(1).innerText(), expected)
    assert.equal(calls.length, start + 2)
    assert.equal(calls[start].auth, 'Bearer ' + linkedKey)
    assert.deepEqual(calls[start + 1].body.messages.at(-1), {
      role: 'tool',
      tool_call_id: 'terminal-' + (start + 1),
      content: expected,
    })
    assert.equal(approvals.length, review ? 1 : 0)
    assert.equal(sessions.at(-1).path, '/local/default/v1/run')
    if (review) {
      assert.equal(approvals[0].session, sessions.at(-1).id)
      assert.equal(approvals[0].allow, true)
    }
  }
}

async function exerciseLinked(browser, origin, baseURL, link) {
  const catalog = { skills: skills.map(({ id, name }) => ({ id, name })), mcp: [] }
  const expected = {
    local: { exec: true, trust: false },
    agent: 'linked',
    model: { baseURL, model: linkedModel },
    friends: [],
    catalog,
  }
  const ticket = link.split('ticket=')[1]
  const { page, initial } = await openProfile(browser, origin, link)
  assert.deepEqual(initial, expected)
  await page.getByTestId('agent').waitFor()
  assert.equal(new URL(page.url()).hash, '')
  assert.equal(
    await page.getByTestId('base-url').count(),
    0,
    'Setup must not interrupt an existing Agent',
  )
  await verifyBrowserStorage(page, ticket)

  const restored = await stateAfter(page, 'state', () => page.reload())
  assert.deepEqual(restored, expected)
  await page.getByTestId('agent').click()
  await send(page, 'Hello linked Friday', { linked: true })
  await page.getByRole('button', { name: 'Agent 设置', exact: true }).click()
  await page.getByRole('tab', { name: '模型配置', exact: true }).click()
  await page.getByText('正在使用本机 Friday Agent 的模型配置').waitFor()
  for (const [field, value] of [
    ['base-url', baseURL],
    ['model-name', linkedModel],
  ]) {
    const input = page.getByTestId(field)
    assert.equal(await input.inputValue(), value)
    assert.equal(await input.isEditable(), false)
  }
  assert.equal(await page.getByTestId('model-key').count(), 0)
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  const friendId = await verifyProfiles(page)
  assert.equal(calls.length, 6)
  await verifyTerminal(page)
  assert.equal(calls.length, 10)
  const cleared = await collaboration.exercise(page, friendId, ticket)
  const total = calls.length
  await verifyBrowserStorage(page, ticket, ...skills.map((skill) => skill.instructions), ...cleared)

  // A spent ticket is ignored. The second browser gets its ordinary, empty profile.
  const guest = await openUnconfigured(browser, origin, link)
  assert.equal(new URL(guest.url()).hash, '')
  const unlinked = await stateAfter(guest, 'state', () => guest.reload())
  assert.deepEqual(unlinked, { model: null, friends: [] })
  await verifyBrowserStorage(guest, ticket)
  assert.equal(calls.length, total)
  assert.deepEqual(failures, [])
}

async function existingAgent(baseURL) {
  const isolated = join(scratch, 'existing-agent-home')
  const directory = join(isolated, '.friday')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const config = {
    provider: {
      type: 'openai-compatible',
      baseURL,
      model: linkedModel,
      apiKeyEnv: 'FRIDAY_API_KEY',
      stream: true,
    },
    body: { type: 'local' },
  }
  await writeFile(join(directory, 'config.json'), JSON.stringify(config), { mode: 0o600 })
  const chatHome = join(isolated, '.friday-chat')
  await mkdir(chatHome, { mode: 0o700 })
  await writeFile(join(chatHome, 'capabilities.json'), JSON.stringify({ skills, mcp: [] }), {
    mode: 0o600,
  })
  return {
    HOME: isolated,
    PATH: process.env.PATH,
    FRIDAY_CHAT_HOME: chatHome,
    FRIDAY_API_KEY: linkedKey,
  }
}

async function launch(executable, environment, test) {
  const reservation = createServer()
  const port = await listen(reservation)
  await new Promise((resolve) => reservation.close(resolve))
  const child = spawn(executable, ['--no-open', '--port', String(port)], {
    env: environment,
    cwd: scratch,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  try {
    const [output] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(10_000) })
    const origin = 'http://localhost:' + port
    assert(String(output).includes(origin))
    assert(!String(output).includes(linkedKey), 'Provider key exposed in launch output')
    await test(origin, String(output))
  } finally {
    for (const context of browser.contexts()) await context.close()
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit')
      child.kill()
      const timeout = setTimeout(() => child.kill('SIGKILL'), 3000)
      await exit
      clearTimeout(timeout)
    }
  }
}

let browser
try {
  const executable = install()
  const modelPort = await listen(provider)
  const baseURL = 'http://127.0.0.1:' + modelPort + '/v1'
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  })
  await launch(executable, env, (origin) => exercise(browser, origin, baseURL))
  await launch(executable, await existingAgent(baseURL), async (origin, output) => {
    const link = output.match(
      /http:\/\/localhost:\d+\/#\/link\?ticket=[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}/,
    )?.[0]
    assert(link && new URL(link).origin === origin, 'Expected a local Friday Agent launch link')
    await exerciseLinked(browser, origin, baseURL, link)
  })
  console.log(
    'PASS  Offline install, manual setup, isolated profiles, memories and skills, automatic Agent setup, single-use links, terminal approvals and private collaboration',
  )
} finally {
  await browser?.close()
  provider.closeAllConnections()
  provider.close()
  await rm(scratch, { recursive: true, force: true })
}
