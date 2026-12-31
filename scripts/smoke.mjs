#!/usr/bin/env node
// Exercise the production bundle against a fresh relay and a mock external Being.
import assert from 'node:assert/strict'
import { canvasPage, verifySurface } from './canvas.mjs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const entry = fileURLToPath(new URL('../dist/chat.mjs', import.meta.url))
await access(entry)
const host = '127.0.0.1'
const token = randomUUID()
const key = randomUUID()
const modelName = 'smoke-test'
const prompt = 'Look up Paris'
const outgoing = 'Private question ' + randomUUID()
const reply = 'Private reply ' + randomUUID()
const draft = 'Unsent draft ' + randomUUID()
const requests = []
const failures = []

async function listen(server) {
  server.listen(0, host)
  await once(server, 'listening')
  return server.address().port
}

// Simulate an external Being endpoint at the reverse proxy path. The shared
// server only serves the PWA and relay, with no gateway or model credentials.
const call = randomUUID()
async function external(route) {
  const request = route.request()
  const path = new URL(request.url()).pathname
  const body = request.postDataJSON()
  requests.push({ path, body, authorization: request.headers().authorization })
  if (path === '/agent/v1/info')
    return route.fulfill({ json: { name: 'River', model: modelName, tools: ['lookup'] } })
  if (path === '/agent/v1/run') {
    const events = [
      { type: 'thinking' },
      { type: 'tool', id: call, name: 'lookup', args: { query: 'Paris' } },
      { type: 'result', id: call, name: 'lookup', result: 'Found Paris' },
      { type: 'text', text: 'Local reply' },
      { type: 'done', used: 12, steps: 2 },
    ]
    return route.fulfill({
      contentType: 'application/x-ndjson',
      body: events.map((e) => JSON.stringify(e)).join('\n') + '\n',
    })
  }
  return route.abort()
}

async function waitForChat(child, origin) {
  for (let i = 0; i < 100; i++) {
    assert.equal(child.exitCode, null, 'The chat server exited before accepting connections')
    const response = await fetch(origin, { signal: AbortSignal.timeout(1000) }).catch(() => null)
    if (response?.ok) {
      await response.body.cancel()
      return
    }
    await sleep(100)
  }
  assert.fail('The chat server did not start')
}

async function openDevice(browser, origin, url, viewport) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport })
  await context.route('**/*', (route) => {
    const request = route.request()
    const wire = [decodeURI(request.url()), request.postData() ?? ''].join(' ')
    if ([outgoing, reply, draft, key].some((secret) => wire.includes(secret))) {
      failures.push('Private data reached a browser HTTP request')
      return route.abort()
    }
    if (
      new URL(request.url()).origin === origin &&
      new URL(request.url()).pathname.startsWith('/agent/v1/')
    )
      return external(route)
    if (new URL(request.url()).origin === origin) return route.continue()
    failures.push('Unexpected cross-origin request')
    return route.abort()
  })
  await context.routeWebSocket(
    (url) => url.href !== origin.replace(/^http/, 'ws') + '/relay',
    (socket) => {
      failures.push('Unexpected WebSocket endpoint')
      return socket.close()
    },
  )
  const page = await canvasPage(await context.newPage())
  page.setDefaultTimeout(10_000)
  page.on('pageerror', (err) => failures.push(err.message))
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => {
      if (
        [outgoing, reply, draft, token, key, prompt].some((secret) =>
          String(payload).includes(secret),
        )
      ) {
        failures.push('Plaintext or credentials reached a relay frame')
      }
    })
  })
  await page.goto(url)
  return page
}

async function send(page, text) {
  const input = page.getByTestId('composer')
  await input.fill(text)
  await verifySurface(page)
  await input.press('Enter')
}

function verifyRelay(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true })
  try {
    const rows = db.prepare('SELECT kind, raw FROM events').all()
    // A sender copy and a recipient copy for each of the two direct messages.
    assert.deepEqual(
      rows.map((row) => row.kind),
      [1059, 1059, 1059, 1059],
    )
    for (const secret of [outgoing, reply, draft, prompt, key, token]) {
      assert(
        !JSON.stringify(rows).includes(secret),
        'Plaintext or credentials reached relay storage',
      )
    }
  } finally {
    db.close()
  }
}

function verifyGateway() {
  assert.deepEqual(
    requests.map((r) => r.path),
    ['/agent/v1/info', '/agent/v1/run'],
  )
  for (const request of requests) assert.equal(request.authorization, 'Bearer ' + token)
  const { session } = requests[1].body
  assert.deepEqual(requests[1].body, { session, message: prompt })
}
async function exercise(browser, origin) {
  const alice = await openDevice(browser, origin, origin)
  await alice.getByTestId('invite').click()
  const invite = await alice.getByTestId('invite-link').inputValue()
  assert.equal(new URL(invite).origin, origin)
  assert.match(new URL(invite).hash, /^#\/add\?u=nprofile1/)
  await alice.reload()

  const bob = await openDevice(browser, origin, invite, { width: 390, height: 844 })
  await bob.getByTestId('add-confirm').click()
  await bob.getByTestId('add-confirm').waitFor({ state: 'hidden' })
  await send(bob, outgoing)
  await alice.getByTestId('peer').first().click()
  await alice.getByTestId('accept').click()
  await alice.getByRole('main').getByText(outgoing, { exact: true }).waitFor()
  await send(alice, reply)
  await bob.getByRole('main').getByText(reply, { exact: true }).waitFor()
  await bob.reload()
  await bob.getByTestId('peer').first().click()
  await bob.getByRole('main').getByText(outgoing, { exact: true }).waitFor()
  await bob.getByRole('main').getByText(reply, { exact: true }).waitFor()
  assert.equal(requests.length, 0, 'Direct messages must never invoke the agent')

  await alice.getByTestId('composer').fill(draft)
  await alice.getByTestId('agent').click()
  assert.equal(await alice.getByTestId('composer').inputValue(), '')
  await alice.getByTestId('connect').click()
  await alice.getByTestId('token').fill(token)
  await alice.getByTestId('connect-confirm').click()
  await alice.getByTestId('connect-confirm').waitFor({ state: 'hidden' })
  await send(alice, prompt)
  await alice.getByText('Found Paris', { exact: true }).waitFor()
  await alice.getByTestId('answer').getByText('Local reply', { exact: true }).waitFor()
  const persisted = await alice.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  for (const secret of [token, key, prompt]) assert(!persisted.includes(secret))
  await alice.reload()
  await alice.getByTestId('agent').click()
  await alice.getByTestId('connect').waitFor()
  assert.deepEqual(failures, [], 'Unexpected browser errors or non-local requests')
}

const directory = await mkdtemp(join(tmpdir(), 'friday-chat-smoke-'))
const dbFile = join(directory, 'relay.sqlite')
let child
let browser
try {
  const reservation = createServer()
  const port = await listen(reservation)
  await new Promise((resolve) => reservation.close(resolve))
  const origin = 'http://' + host + ':' + port
  // Pass a clean environment so developer credentials and workspace grants cannot enter the test.
  child = spawn(process.execPath, [entry], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      HOST: host,
      PORT: String(port),
      FRIDAY_DB: dbFile,
      FRIDAY_CHAT_ORIGIN: origin,
    },
  })
  await waitForChat(child, origin)
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  })
  await exercise(browser, origin)
  verifyRelay(dbFile)
  verifyGateway()
  console.log(
    'PASS  Private chat, reload, relay storage, external Being events and transport isolation',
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

  await rm(directory, { recursive: true, force: true })
}
