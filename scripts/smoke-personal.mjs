#!/usr/bin/env node
// Run the packaged CLI as a user would. All browser and provider traffic stays on loopback.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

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
const calls = []
const sessions = []
const failures = []

const provider = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  calls.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const token = {
    choices: [{ delta: { content: 'Local answer ' + calls.length }, finish_reason: null }],
  }
  const message = {
    choices: [{ delta: { content: '' }, finish_reason: 'stop' }],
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
    if (url.pathname.endsWith('/v1/run')) sessions.push(req.postDataJSON().session)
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
    ![providerKey, linkedKey].some((key) => JSON.stringify(state).includes(key)),
    'A settings response exposed the provider key',
  )
  return state
}

async function send(page, prompt, { asFriend = false, linked = false } = {}) {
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
  assert.deepEqual(
    body.messages.filter((m) => m.role === 'user'),
    [{ role: 'user', content: prompt }],
  )
  const system = body.messages.find((m) => m.role === 'system').content
  for (const field of Object.values(friend)) assert.equal(system.includes(field), asFriend)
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
  assert.notEqual(sessions[0], sessions[1], 'Friend and default Agent must use distinct sessions')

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

async function exerciseLinked(browser, origin, baseURL, link) {
  const expected = { agent: 'linked', model: { baseURL, model: linkedModel }, friends: [] }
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
  await verifyBrowserStorage(page, ticket)

  // A spent ticket is ignored. The second browser gets its ordinary, empty profile.
  const guest = await openUnconfigured(browser, origin, link)
  assert.equal(new URL(guest.url()).hash, '')
  const unlinked = await stateAfter(guest, 'state', () => guest.reload())
  assert.deepEqual(unlinked, { model: null, friends: [] })
  await verifyBrowserStorage(guest, ticket)
  assert.equal(calls.length, 4)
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
  return {
    HOME: isolated,
    PATH: process.env.PATH,
    FRIDAY_CHAT_HOME: join(isolated, '.friday-chat'),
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
    'PASS  Offline install, manual setup, isolated friend roles, automatic Agent setup and single-use links',
  )
} finally {
  await browser?.close()
  provider.closeAllConnections()
  provider.close()
  await rm(scratch, { recursive: true, force: true })
}
