#!/usr/bin/env node
// Run the packaged CLI as a user would. All browser and provider traffic stays on loopback.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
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
const model = 'local-test'
const friend = { name: 'Ivy', gender: 'she/her', persona: 'Answer in short poems about glaciers.' }
const prompts = ['Hello Friday', 'Hello Ivy', 'Welcome back Ivy']
const calls = []
const sessions = []
const failures = []

const provider = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  calls.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const message = {
    choices: [{ delta: { content: 'Local answer ' + calls.length }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 8, completion_tokens: 3 },
  }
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

async function openProfile(browser, origin) {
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
  const initial = await stateAfter(page, 'state', () => page.goto(origin))
  assert.deepEqual(initial, { model: null, friends: [] })
  await page.getByTestId('base-url').waitFor()
  assert.equal(await page.getByTestId('model-key').inputValue(), '')
  return page
}

async function stateAfter(page, action, perform) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/local/v1/' + action),
    perform(),
  ])
  assert.equal(response.status(), 200)
  const state = await response.json()
  assert(
    !JSON.stringify(state).includes(providerKey),
    'A settings response exposed the provider key',
  )
  return state
}

async function send(page, turn) {
  const composer = page.getByTestId('composer')
  await composer.fill(prompts[turn])
  await composer.press('Enter')
  await page
    .getByTestId('answer')
    .filter({ hasText: 'Local answer ' + (turn + 1) })
    .waitFor()
  const { path, auth, body } = calls[turn]
  assert.equal(path, '/v1/chat/completions')
  assert.equal(auth, 'Bearer ' + providerKey)
  assert.equal(body.model, model)
  assert.equal(body.stream, true)
  assert.deepEqual(
    body.messages.filter((m) => m.role === 'user'),
    [{ role: 'user', content: prompts[turn] }],
  )
  const system = body.messages.find((m) => m.role === 'system').content
  for (const field of Object.values(friend)) assert.equal(system.includes(field), turn !== 0)
}

async function exercise(browser, origin, baseURL) {
  const page = await openProfile(browser, origin)
  await page.getByTestId('base-url').fill(baseURL)
  await page.getByTestId('model-key').fill(providerKey)
  await page.getByTestId('model-name').fill(model)
  const state = await stateAfter(page, 'model', () => page.getByTestId('save-model').click())
  assert.deepEqual(state, { model: { baseURL, model }, friends: [] })
  await send(page, 0)

  await page.locator('.side-head button[aria-label="新建聊天"]').click()
  await page.getByTestId('new-friend').click()
  for (const [field, value] of Object.entries(friend))
    await page.getByTestId('friend-' + field).fill(value)
  const configured = await stateAfter(page, 'friends', () =>
    page.getByTestId('save-friend').click(),
  )
  await page.getByTestId('save-friend').waitFor({ state: 'hidden' })
  await send(page, 1)
  assert.notEqual(sessions[0], sessions[1], 'Friend and default Agent must use distinct sessions')

  const restored = await stateAfter(page, 'state', () => page.reload())
  assert.deepEqual(restored, configured)
  await page.getByTestId('friend').first().click()
  await send(page, 2)
  const savedInBrowser = await page.evaluate(async (secret) => {
    const present = (value) => JSON.stringify(value).includes(secret)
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
  }, providerKey)
  assert(!savedInBrowser, 'Provider key persisted in the browser')
  const directory = join(home, 'personal')
  const files = await readdir(directory)
  assert.equal(files.length, 1)
  const profile = await readFile(join(directory, files[0]))
  for (const marker of [providerKey, friend.persona])
    assert(!profile.includes(marker), 'Unprotected local profile')

  const guest = await openProfile(browser, origin)
  assert.equal(await guest.getByTestId('friend').count(), 0)
  assert.equal(calls.length, 3)
  assert.deepEqual(failures, [])
}

let child
let browser
try {
  const executable = install()
  const modelPort = await listen(provider)
  const reservation = createServer()
  const port = await listen(reservation)
  await new Promise((resolve) => reservation.close(resolve))
  child = spawn(executable, ['--no-open', '--port', String(port)], {
    env,
    cwd: scratch,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [output] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(10_000) })
  const origin = 'http://localhost:' + port
  assert(String(output).includes(origin))
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  })
  await exercise(browser, origin, 'http://127.0.0.1:' + modelPort + '/v1')
  console.log(
    'PASS  Offline CLI install, private model setup, friend roles, isolated sessions and reload',
  )
} finally {
  await browser?.close()
  if (child && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit')
    child.kill()
    const timeout = setTimeout(() => child.kill('SIGKILL'), 3000)
    await exit
    clearTimeout(timeout)
  }
  provider.closeAllConnections()
  provider.close()
  await rm(scratch, { recursive: true, force: true })
}
