#!/usr/bin/env node
// Exercise the production bundle against a fresh relay and a local model double.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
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
const file = { path: 'demo.txt', content: randomUUID() }
const prompt = 'Write ' + file.content + ' to ' + file.path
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

const model = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  requests.push({ path: req.url, authorization: req.headers.authorization, body })
  if (requests.length === 1) {
    const call = {
      id: 'approval-check',
      type: 'function',
      function: { name: 'fs_write', arguments: JSON.stringify(file) },
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [call] } }],
        usage: { prompt_tokens: 4, completion_tokens: 3 },
      }),
    )
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const frames = [
    {
      choices: [{ delta: { reasoning_content: 'Checking the local test.' }, finish_reason: null }],
    },
    { choices: [{ delta: { content: '**Local' }, finish_reason: null }] },
    {
      choices: [{ delta: { content: ' reply**' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 2 },
    },
  ]
  for (const frame of frames) res.write('data: ' + JSON.stringify(frame) + '\n\n')
  res.end('data: [DONE]\n\n')
})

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
  const page = await context.newPage()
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

function verifyModel() {
  assert.equal(requests.length, 2)
  for (const request of requests) {
    assert.equal(request.path, '/v1/chat/completions')
    assert.equal(request.authorization, 'Bearer ' + key)
    for (const secret of [outgoing, reply, draft, key, token]) {
      assert(!request.body.includes(secret), 'Direct messages or credentials reached the model')
    }
    const body = JSON.parse(request.body)
    assert.equal(body.model, modelName)
    assert.equal(body.stream, true)
    assert.deepEqual(
      body.messages.filter((m) => m.role === 'user'),
      [{ role: 'user', content: prompt }],
    )
  }
  const last = JSON.parse(requests[1].body).messages.at(-1)
  assert.deepEqual(last, { role: 'tool', tool_call_id: 'approval-check', content: 'written' })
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
  const approve = alice.getByRole('button', { name: '允许一次' })
  await approve.waitFor()
  await assert.rejects(access(join(workspace, file.path)), { code: 'ENOENT' })
  await approve.click()
  await alice.getByText('written', { exact: true }).waitFor()
  assert.equal(await readFile(join(workspace, file.path), 'utf8'), file.content)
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
const workspace = join(directory, 'workspace')
let child
let browser
try {
  await mkdir(workspace)
  const modelPort = await listen(model)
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
      FRIDAY_WORKSPACE: workspace,
      FRIDAY_CHAT_ORIGIN: origin,
      FRIDAY_WITH_AGENT: '1',
      FRIDAY_CHAT_TOKEN: token,
      FRIDAY_MODEL: modelName,
      FRIDAY_API_KEY: key,
      FRIDAY_BASE_URL: 'http://' + host + ':' + modelPort + '/v1',
    },
  })
  await waitForChat(child, origin)
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  })
  await exercise(browser, origin)
  verifyRelay(dbFile)
  verifyModel()
  console.log(
    'PASS  Private chat, reload, relay storage, tool approval, Agent streaming and model isolation',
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
  model.closeAllConnections()
  model.close()
  await rm(directory, { recursive: true, force: true })
}
