#!/usr/bin/env node
// Run the packaged CLI as a user would. All browser and provider traffic stays on loopback.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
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
const firstAgent = { id: 'default', name: 'Friday', gender: '', persona: '' }
const extra = { name: '小满', gender: '女', persona: '一位旅行作家，擅长规划周末的短途旅行。' }
const skills = [
  {
    id: 'spectra',
    name: 'Spectral notes',
    instructions: 'Mark optical readings with SPECTRA-143.',
  },
  { id: 'flags', name: 'Signal flags', instructions: 'Tag every maritime report with FLAGS-766.' },
]
const primary = {
  name: 'Aster-Q7',
  gender: 'they/them',
  persona: 'Explain observatory reports in plain language.',
  memory: 'My telescope is named Vega-471.',
  skills: ['spectra'],
  mcp: [],
}
const companion = {
  name: 'Milo-K2',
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
  ['Show the working directory', 'pwd'],
  ['Print a test message', 'printf approved'],
])

const provider = createServer(async (req, res) => {
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) body += chunk
  calls.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const last = calls.at(-1).body.messages.at(-1)
  if (last.content === 'test idle') {
    res.write(': connected\n\n')
    return
  }
  const command = last.role === 'user' && commands.get(last.content)
  const feeling = last.content === '你现在感觉如何？'
  const delta = feeling
    ? {
        tool_calls: [
          {
            index: 0,
            id: 'self',
            type: 'function',
            function: { name: 'introspect', arguments: '{}' },
          },
        ],
      }
    : command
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
    choices: [{ delta: { content: '' }, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 8, completion_tokens: 3 },
  }
  // Compatible providers can send role-only or empty content before the first token.
  res.write(
    'data: {"choices":[{"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
  )
  res.write('data: ' + JSON.stringify(token) + '\n\n')
  if (last.content === '你好，我叫小南。以后请用中文回答。') {
    res.write('data: ' + JSON.stringify(message) + '\n\n')
    return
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

async function openProfile(browser, origin, entry = origin, storageState) {
  const context = await browser.newContext({ serviceWorkers: 'block', storageState })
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
  assert.deepEqual(initial, { model: null, agents: [firstAgent] })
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

async function send(page, prompt, { asExtra = false, linked = false, profile, prior = [] } = {}) {
  const turn = calls.length
  const composer = page.getByTestId('composer')
  await composer.fill(prompt)
  await composer.press('Enter')
  await page
    .getByTestId('answer')
    .filter({ hasText: 'Local answer ' + (turn + 1) })
    .waitFor()
  await page.locator('.agent-turn').last().getByText('1 步 · 3 tokens', { exact: true }).waitFor()
  assert.equal(await page.locator('.agent-turn .failure').count(), 0)
  const { path, auth, body } = calls[turn]
  assert.equal(path, '/v1/chat/completions')
  assert(auth === 'Bearer ' + (linked ? linkedKey : providerKey), 'Wrong provider credential')
  assert.equal(body.model, linked ? linkedModel : model)
  assert.equal(body.stream, true)
  if (linked)
    assert.deepEqual(body.tools.map((t) => t.function.name).sort(), [
      'fs_read',
      'fs_write',
      'introspect',
      'sandbox_exec',
    ])
  else
    assert.deepEqual(
      body.tools.map((t) => t.function.name),
      ['introspect'],
    )
  assert.deepEqual(
    body.messages.filter((m) => m.role === 'user' && !m.content.startsWith('Reference data only.')),
    [...prior, prompt].map((content) => ({ role: 'user', content })),
  )
  const system = body.messages.find((m) => m.role === 'system').content
  for (const field of Object.values(extra)) assert.equal(system.includes(field), asExtra)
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

async function screenshot(page, name, target = page.getByRole('dialog')) {
  const directory = process.env.FRIDAY_AGENT_SHOTS
  if (!directory) return
  assert(isAbsolute(directory), 'FRIDAY_AGENT_SHOTS must be an absolute directory')
  await mkdir(directory, { recursive: true })
  const original = page.viewportSize()
  if (name === 'editor') await page.setViewportSize({ width: 424, height: 1200 })
  if (name === 'sidebar') await page.setViewportSize({ width: 1280, height: 320 })
  await page.mouse.move(0, 0)
  await verifyBrowserStorage(page, scratch)
  await target.screenshot({
    path: join(directory, 'agent-' + name + '.png'),
    animations: 'disabled',
  })
  await page.setViewportSize(original)
}

const row = (page, id) => page.locator('[data-testid="agent"][data-agent-id="' + id + '"]')

async function verifyRows(page, agents) {
  await page.locator('.side-head').waitFor()
  const rows = page.getByTestId('agent')
  assert.equal(await page.locator('.conv-list .conv').count(), agents.length)
  assert.equal(await rows.count(), agents.length)
  assert.doesNotMatch(await page.locator('.conv-list').innerText(), /虚拟好友|默认好友|\bAI\b/)
  for (const [index, agent] of agents.entries()) {
    const item = rows.nth(index)
    assert.equal(await item.getAttribute('data-agent-id'), agent.id)
    assert.equal(await item.locator('.conv-title').textContent(), agent.name)
    assert.equal(await item.locator('.badge').textContent(), 'Agent')
  }
}

async function openManagement(page) {
  await page.getByTestId('profile').click()
  await page.getByRole('button', { name: 'Agent 管理', exact: true }).click()
  const tab = page.getByRole('tab', { name: 'Agent 管理', exact: true })
  await tab.waitFor()
  assert.equal(await tab.getAttribute('aria-selected'), 'true')
  assert.doesNotMatch(await page.getByRole('dialog').innerText(), /好友|\bAI\b/)
}

async function mutate(page, op, id) {
  const button =
    op === 'delete'
      ? page.getByRole('button', { name: '确认删除', exact: true })
      : page.getByTestId('save-agent')
  const [request, state] = await Promise.all([
    page.waitForRequest((req) => new URL(req.url()).pathname === '/local/v1/agents'),
    stateAfter(page, 'agents', () => button.click()),
  ])
  const body = request.postDataJSON()
  assert.equal(request.method(), 'POST')
  assert.equal(body.op, op)
  if (op === 'delete') assert.deepEqual(body, { op, id })
  else {
    const saved = state.agents.find((agent) => agent.id === (id ?? body.agent.id))
    assert(saved)
    assert.deepEqual(body, { op, agent: saved })
  }
  await button.waitFor({ state: 'hidden' })
  return state
}

// A fresh browser starts with Friday, but neither Friday nor its original ID is required.
async function verifyDeletion(page, peerId) {
  const stored = await stateAfter(page, 'state', () => page.reload())
  const remaining = stored.agents.find((agent) => agent.id === peerId)
  assert(remaining)
  await openManagement(page)
  await page.getByRole('button', { name: '编辑 ' + primary.name, exact: true }).click()
  await page.getByText('编辑 Agent', { exact: true }).waitFor()
  await page.getByRole('button', { name: '删除 Agent', exact: true }).click()
  const next = await mutate(page, 'delete', 'default')
  assert.deepEqual(next, {
    ...stored,
    history: { [peerId]: stored.history[peerId] },
    agents: [remaining],
  })
  assert.deepEqual(await stateAfter(page, 'state', () => page.reload()), next)
  await verifyRows(page, [remaining])
  await row(page, peerId).click()
  await page.getByRole('button', { name: 'Agent 设置', exact: true }).click()
  assert.equal(await page.getByTestId('agent-memory').inputValue(), companion.memory)
  await page.getByRole('button', { name: '删除 Agent', exact: true }).click()
  const empty = await mutate(page, 'delete', peerId)
  const { history, ...settings } = stored
  assert.deepEqual(empty, { ...settings, agents: [] })
  assert.deepEqual(await stateAfter(page, 'state', () => page.reload()), empty)
  await verifyRows(page, [])
  await openManagement(page)
  await page.getByText('还没有 Agent', { exact: true }).waitFor()
  await page.getByRole('dialog').getByRole('button', { name: '新建 Agent', exact: true }).click()
  await page.getByTestId('agent-name').fill('New start')
  const fresh = await mutate(page, 'create')
  assert.equal(fresh.agents.length, 1)
  const [created] = fresh.agents
  assert.equal(created.name, 'New start')
  assert(!['default', peerId].includes(created.id))
  assert.deepEqual(await stateAfter(page, 'state', () => page.reload()), fresh)
  await verifyRows(page, [created])
}

async function exercise(browser, origin, baseURL) {
  const page = await openUnconfigured(browser, origin)
  await screenshot(page, 'model')
  await page.getByTestId('base-url').fill(baseURL)
  await page.getByTestId('model-key').fill(providerKey)
  await page.getByTestId('model-name').fill(model)
  const state = await stateAfter(page, 'model', () => page.getByTestId('save-model').click())
  assert.deepEqual(state, { model: { baseURL, model }, agents: [firstAgent] })
  await send(page, 'Hello Friday')

  await page.locator('.side-head button[aria-label="新建聊天"]').click()
  await page.getByRole('dialog').getByRole('button', { name: '新建 Agent', exact: true }).waitFor()
  await page.getByTestId('new-agent').click()
  await page.getByText('新建 Agent', { exact: true }).waitFor()
  for (const [field, value] of Object.entries(extra))
    await page.getByTestId('agent-' + field).fill(value)
  const configured = await mutate(page, 'create')
  assert.deepEqual(configured.agents[0], firstAgent)
  const id = configured.agents[1].id
  await send(page, '你好，小满', { asExtra: true })
  assert.notEqual(sessions[0].id, sessions[1].id, 'Agents must use distinct sessions')

  const restored = await stateAfter(page, 'state', () => page.reload())
  assert.equal(restored.history[id].preview, '你好，小满')
  assert.deepEqual(restored, {
    ...configured,
    history: { ...configured.history, [id]: restored.history[id] },
  })
  await verifyRows(page, [firstAgent, { id, ...extra }])
  await screenshot(page, 'sidebar', page.locator('.sidebar'))
  await openManagement(page)
  await screenshot(page, 'roster')
  await page.getByRole('button', { name: '编辑 ' + extra.name, exact: true }).click()
  await page.getByText('编辑 Agent', { exact: true }).waitFor()
  await screenshot(page, 'editor')
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await row(page, id).click()
  await page.getByText('Local answer 2', { exact: true }).waitFor()
  await send(page, '周末去哪儿旅行？', { asExtra: true, prior: ['你好，小满'] })
  await verifyBrowserStorage(page)

  assert.deepEqual(await readdir(join(home, 'personal')), [])
  const files = (await readdir(home)).filter((name) => name.startsWith('agent.db'))
  assert(files.includes('agent.db'))
  for (const file of files) {
    const profile = await readFile(join(home, file))
    for (const marker of [providerKey, extra.persona, '你好，小满', 'Local answer 2'])
      assert(!profile.includes(marker), 'Unprotected personal chat payload')
  }
  restart = { port: Number(new URL(origin).port), state: await page.context().storageState(), id }
  const guest = await openUnconfigured(browser, origin)
  await verifyRows(guest, [firstAgent])
  assert.equal(calls.length, 3)
  assert.deepEqual(failures, [])
}

async function saveProfile(page, profile) {
  await page.getByText(profile === primary ? '编辑 Agent' : '新建 Agent', { exact: true }).waitFor()
  for (const field of ['name', 'gender', 'persona', 'memory']) {
    await page.getByTestId('agent-' + field).fill(profile[field])
  }
  for (const skill of skills) {
    const option = page.getByRole('checkbox', { name: skill.name, exact: true })
    assert(!(await option.isChecked()), 'New profiles must not inherit another profile’s skills')
    if (profile.skills.includes(skill.id)) await option.check()
  }
  const state = await mutate(
    page,
    profile === primary ? 'update' : 'create',
    profile === primary ? 'default' : undefined,
  )
  await page.getByRole('heading', { name: profile.name, exact: true }).waitFor()
  const actual = state.agents.find((agent) => agent.name === profile.name)
  for (const [field, value] of Object.entries(profile)) {
    assert.deepEqual(field === 'mcp' ? (actual[field] ?? []) : actual[field], value)
  }
  return state
}

async function verifyProfiles(page) {
  await page.getByRole('button', { name: 'Agent 设置', exact: true }).click()
  await saveProfile(page, primary)
  await page.locator('.side-head button[aria-label="新建聊天"]').click()
  await page.getByRole('dialog').getByRole('button', { name: '新建 Agent', exact: true }).waitFor()
  await page.getByTestId('new-agent').click()
  const configured = await saveProfile(page, companion)
  const restored = await stateAfter(page, 'state', () => page.reload())
  assert.deepEqual(restored, configured)
  const first = sessions.length
  const id = restored.agents[1].id
  await verifyRows(page, [
    { id: 'default', ...primary },
    { id, ...companion },
  ])
  for (const [agentId, profile] of [
    ['default', primary],
    [id, companion],
  ]) {
    await row(page, agentId).click()
    await send(page, profile.name + '，周六要准备些什么？', { linked: true, profile })
  }
  assert.notEqual(sessions[first].id, sessions[first + 1].id)
  assert.equal(sessions[first].path, '/local/default/v1/run')
  assert.equal(sessions[first + 1].path, '/local/' + id + '/v1/run')
  return id
}

async function verifyTerminal(page) {
  await row(page, 'default').click()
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
    assert(calls[start].auth === 'Bearer ' + linkedKey, 'Wrong terminal provider credential')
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
    agents: [firstAgent],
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
  const peerId = await verifyProfiles(page)
  assert.equal(calls.length, 6)
  await verifyTerminal(page)
  await stateAfter(page, 'state', () => page.reload())
  await row(page, 'default').click()
  await page
    .locator('.agent-turn .tool')
    .filter({ hasText: 'printf approved' })
    .getByText('approved', { exact: false })
    .last()
    .waitFor()
  assert.equal(await page.locator('.agent-turn .tool').count(), 2)
  assert.equal(await page.getByRole('button', { name: '允许一次' }).count(), 0)
  assert.equal(approvals.length, 1)
  assert.equal(calls.length, 10)
  await verifyBrowserStorage(page, ticket, ...skills.map((skill) => skill.instructions))
  await verifyDeletion(page, peerId)

  // A spent ticket is ignored. The second browser gets its own initial roster.
  const guest = await openUnconfigured(browser, origin, link)
  assert.equal(new URL(guest.url()).hash, '')
  const unlinked = await stateAfter(guest, 'state', () => guest.reload())
  assert.deepEqual(unlinked, { model: null, agents: [firstAgent] })
  await verifyBrowserStorage(guest, ticket)
  assert.equal(calls.length, 10)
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

async function verifyRestart(origin) {
  const { page, initial } = await openProfile(browser, origin, origin, restart.state)
  assert.equal(initial.history[restart.id].preview, '周末去哪儿旅行？')
  await row(page, restart.id).click()
  await page.getByText('Local answer 3', { exact: true }).waitFor()
  assert.equal(await page.getByTestId('answer').count(), 2)
  assert.equal(calls.length, 10)
  await send(page, '继续刚才的计划', { asExtra: true, prior: ['你好，小满', '周末去哪儿旅行？'] })
  const session = sessions.at(-1).id
  await page.getByRole('button', { name: '新对话', exact: true }).click()
  await page.getByTestId('answer').first().waitFor({ state: 'hidden' })
  await send(page, '今天读什么书？', { asExtra: true })
  assert.notEqual(sessions.at(-1).id, session)
  const history = page.getByRole('button', { name: '历史对话', exact: true })
  await history.click()
  const items = page.getByTestId('history-item')
  await items.nth(1).waitFor()
  assert.equal(await items.count(), 2)
  await screenshot(page, 'history')
  await items.filter({ hasText: '你好，小满' }).click()
  await page.getByText('Local answer 11', { exact: true }).waitFor()
  assert.equal(await page.getByTestId('answer').count(), 3)
  await history.click()
  await page.getByTestId('history-delete').first().click()
  await page.getByRole('button', { name: '确认删除', exact: true }).click()
  await items.first().waitFor()
  assert.equal(await items.count(), 1)
  const state = await stateAfter(page, 'state', () => page.reload())
  assert.equal(state.history[restart.id].session, session)
  await row(page, restart.id).click()
  await page.getByText('Local answer 11', { exact: true }).waitFor()
  assert.equal(calls.length, 12)
  const fresh = page.getByRole('button', { name: '新对话', exact: true })
  await fresh.click()
  await send(page, '你好，我叫小南。以后请用中文回答。', { asExtra: true })
  assert.equal(calls.length, 13)
  await fresh.click()
  await send(page, '称呼我试试看', { asExtra: true })
  assert.match(calls.at(-1).body.messages.at(-2).content, /小南/)
  await stateAfter(page, 'state', () => page.reload())
  await row(page, restart.id).click()
  await page.getByText('Local answer 14', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Agent 设置', exact: true }).click()
  assert(await page.getByTestId('agent-auto-memory').isChecked())
  assert(!(await page.getByTestId('agent-model-memory').isChecked()))
  await page.getByTestId('memory-list').click()
  const notes = page.getByTestId('memory-item')
  await notes.nth(1).waitFor()
  await screenshot(page, 'auto-memory', page.locator('.auto-memory'))
  assert.equal(await notes.count(), 2)
  await notes.filter({ hasText: '小南' }).getByTestId('memory-forget').click()
  await notes.nth(1).waitFor({ state: 'hidden' })
  assert.match(await notes.first().innerText(), /中文/)
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await fresh.click()
  await send(page, '再试一次', { asExtra: true })
  assert.doesNotMatch(calls.at(-1).body.messages.at(-2).content, /小南/)
  assert.match(calls.at(-1).body.messages.at(-2).content, /中文/)
  const composer = page.getByTestId('composer')
  await composer.fill('test idle')
  await composer.press('Enter')
  await page.getByText('等待模型响应…').waitFor()
  await page.getByRole('button', { name: '停止生成', exact: true }).click()
  await page.getByText('已停止生成', { exact: false }).waitFor()
  await stateAfter(page, 'state', () => page.reload())
  await row(page, restart.id).click()
  await page.getByText('回复中断，未收到完整回答。', { exact: false }).waitFor()
  assert.equal(await page.getByText(/操作可能已执行/).count(), 0)
  assert.equal(calls.length, 16)
  const decisions = approvals.length
  await fresh.click()
  await composer.fill('你现在感觉如何？')
  await composer.press('Enter')
  await page.getByText('内省', { exact: true }).waitFor()
  await page.getByText('Local answer 18', { exact: true }).waitFor()
  const inspected = calls.at(-1).body.messages
  assert.doesNotMatch(inspected[0].content, /psyche|pleasure|valence|fatigue|signals/i)
  const impression = inspected.at(-1)
  assert.equal(impression.role, 'tool')
  assert.equal(impression.tool_call_id, 'self')
  assert.match(
    impression.content,
    /^(Calm and steady|Content|A little down|Uneasy|Relieved)\. (Well rested|Tired)\.$/,
  )
  assert.equal(approvals.length, decisions)
  await stateAfter(page, 'state', () => page.reload())
  await row(page, restart.id).click()
  await page.getByText('内省', { exact: true }).waitFor()
  await page.getByText(impression.content, { exact: true }).waitFor()
  assert.equal(calls.length, 18)
  assert.deepEqual(failures, [])
}

async function launch(executable, environment, test, port) {
  if (!port) {
    const reservation = createServer()
    port = await listen(reservation)
    await new Promise((resolve) => reservation.close(resolve))
  }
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

let browser, restart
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
  await launch(executable, env, verifyRestart, restart.port)
  console.log(
    'PASS  Being introspection and replay, auto memory, forgetting, missing SSE terminator, manual stop, SQLite across process restarts, restored model context and tool results, history switching and deletion, offline install, manual setup, unified Agent creation, editing, deletion, memory and skill isolation, automatic Agent setup, single-use links and terminal approvals',
  )
} finally {
  await browser?.close()
  provider.closeAllConnections()
  provider.close()
  await rm(scratch, { recursive: true, force: true })
}
