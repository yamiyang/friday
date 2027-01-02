#!/usr/bin/env node
// Run the packaged CLI as a user would. All browser and provider traffic stays on loopback.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { button, fill, fillAfter, message, mirror, row, submit } from './canvas.mjs'

const tarball = fileURLToPath(new URL('../.release/friday-chat.tgz', import.meta.url))
const scratch = await mkdtemp(join(tmpdir(), 'friday-personal-'))
const home = join(scratch, 'profile')
const prefix = join(scratch, 'install')
const env = { HOME: scratch, PATH: process.env.PATH, FRIDAY_CHAT_HOME: home }
const a2aNote = 'A2A body loan note'
await writeFile(join(scratch, 'a2a-note.txt'), a2aNote)
await mkdir(join(scratch, '.friday', 'local-body'), { recursive: true })
await writeFile(
  join(
    scratch,
    '.friday',
    'local-body',
    createHash('sha256').update(JSON.stringify('甲')).digest('hex') + '.json',
  ),
  JSON.stringify({ version: 1, being: '甲', relationship: 'private' }),
  { mode: 0o600 },
)
const providerKey = randomUUID()
const linkedKey = randomUUID()
const linkedModel = 'existing-agent'
const model = 'local-test'
const firstAgent = { id: 'default', name: 'Friday', gender: '', persona: '' }
const extra = { name: '小满', gender: '女', persona: '一位旅行作家，擅长规划周末的短途旅行。' }
const calls = []
const sessions = []
const failures = []
const approvals = []
const waitFor = async (check, ms = 15000) => {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw Error('Timed out waiting for condition')
}
const commands = new Map([
  ['Show the working directory', 'pwd'],
  ['Print a test message', 'printf approved'],
])

// Written by Being in the language of the request.
const terminalNote = 'Terminal on this computer. Commands can reach files outside the workspace'
const declined = 'The action was declined.'

const provider = createServer(async (req, res) => {
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) body += chunk
  calls.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) })
  const { messages } = calls.at(-1).body
  const last = messages.at(-1)
  const directoryRequest = last.content === 'lookup directory'
  const broken = last.content === 'missing note'
  const memory =
    last.content === 'save'
      ? 'memory_remember'
      : last.content === 'recall' || directoryRequest || broken
        ? 'memory_read'
        : undefined
  const ref = broken
    ? 'invalid-ref'
    : directoryRequest
      ? 'memory:directory'
      : JSON.stringify(messages.at(-2)).match(/[a-f0-9]{24}/)?.[0]
  const args = last.content === 'save' ? { label: 'Weekend', detail: 'Train to Suzhou' } : { ref }
  const sessionLookup = last.content === 'Who messaged you?'
  const previousTool = messages.at(-2)?.tool_calls?.[0]?.function?.name
  const listed = last.role === 'tool' && previousTool === 'session_list'
  const historyRead = last.role === 'tool' && previousTool === 'session_read'
  const sessionTool = sessionLookup ? 'session_list' : listed ? 'session_read' : undefined
  const sessionArgs = listed
    ? (() => {
        const list = JSON.parse(last.content).sessions
        const human =
          list.find((item) => item.title === 'Private hello' || item.lastMessage === 'Private hello') ??
          list.find((item) => item.kind === 'human') ??
          list[0]
        return { session: human.id, before: '' }
      })()
    : { cursor: '' }
  const memoTask = last.content === 'memo task'
  const memoResume = last.content === 'memo resume'
  const memoFinish = last.content === 'memo finish'
  const memoUpdateNotes = last.content === 'memo update notes'
  const memoClearNotes = last.content === 'memo clear notes'
  const memoInvalidTitle = last.content === 'memo invalid title'
  const a2aFanout = last.content === 'a2a fanout'
  const contactListResult = last.role === 'tool' && previousTool === 'contact_list'
  const fanoutContacts = contactListResult
    ? (() => {
        try {
          const list = JSON.parse(last.content)
          return Array.isArray(list)
            ? list.filter((item) => ['甲', '乙', '丙'].includes(item.name))
            : []
        } catch {
          return []
        }
      })()
    : []
  const guestHello = last.role === 'user' && /^hello /.test(String(last.content ?? ''))
  const guestRead = last.role === 'tool' && last.tool_call_id === 'guest-read'
  const guestExec = last.role === 'tool' && last.tool_call_id === 'guest-exec'
  const memoId = JSON.stringify(messages).match(/memo:([0-9a-f-]{36})/)?.[1]
  const command = commands.get(last.content)
  const message = memoTask
    ? {
        tool_calls: [
          {
            id: 'memo1',
            type: 'function',
            function: {
              name: 'memo_add',
              arguments: JSON.stringify({
                title: 'Plan weekend trip',
                notes: 'Train to Suzhou',
                status: '',
                priority: '4',
                due: '',
                tags: '',
                links: '',
                session_id: '',
              }),
            },
          },
        ],
      }
    : memoResume
      ? {
          tool_calls: [
            {
              id: 'memo2',
              type: 'function',
              function: { name: 'memo_list', arguments: JSON.stringify({ status: '', tag: '', limit: '' }) },
            },
          ],
        }
      : memoFinish
        ? {
            tool_calls: [
              {
                id: 'memo3',
                type: 'function',
                function: { name: 'memo_done', arguments: JSON.stringify({ id: memoId }) },
              },
            ],
          }
        : memoUpdateNotes
          ? {
              tool_calls: [
                {
                  id: 'memo4',
                  type: 'function',
                  function: {
                    name: 'memo_update',
                    arguments: JSON.stringify({ id: memoId, notes: 'Updated notes' }),
                  },
                },
              ],
            }
          : memoInvalidTitle
            ? {
                tool_calls: [
                  {
                    id: 'memo5',
                    type: 'function',
                    function: {
                      name: 'memo_update',
                      arguments: JSON.stringify({ id: memoId, title: '' }),
                    },
                  },
                ],
              }
            : memoClearNotes
              ? {
                  tool_calls: [
                    {
                      id: 'memo6',
                      type: 'function',
                      function: {
                        name: 'memo_update',
                        arguments: JSON.stringify({ id: memoId, notes: '' }),
                      },
                    },
                  ],
                }
              : guestHello && last.content === 'hello 甲'
                ? {
                    tool_calls: [
                      {
                        id: 'guest-read',
                        type: 'function',
                        function: { name: 'fs_read', arguments: JSON.stringify({ path: 'a2a-note.txt' }) },
                      },
                    ],
                  }
                : guestRead
                  ? {
                      tool_calls: [
                        {
                          id: 'guest-exec',
                          type: 'function',
                          function: { name: 'sandbox_exec', arguments: JSON.stringify({ command: 'printf a2a-ok' }) },
                        },
                      ],
                    }
                  : guestExec
                    ? { content: 'report received' }
                    : a2aFanout
                ? {
                    tool_calls: [
                      {
                        id: 'list1',
                        type: 'function',
                        function: { name: 'contact_list', arguments: '{}' },
                      },
                    ],
                  }
                : fanoutContacts.length === 3
                  ? {
                      tool_calls: fanoutContacts.map((contact, index) => ({
                        id: 'fan' + (index + 1),
                        type: 'function',
                        function: {
                          name: 'contact_send',
                          arguments: JSON.stringify({
                            to: contact.id,
                            text: 'hello ' + contact.name,
                            title: 'Greet subordinate',
                          }),
                        },
                      })),
                    }
                  : command
    ? {
        tool_calls: [
          {
            id: 'exec',
            type: 'function',
            function: { name: 'sandbox_exec', arguments: JSON.stringify({ command }) },
          },
        ],
      }
    : memory || sessionTool
      ? {
          tool_calls: [
            {
              id: 'call1',
              type: 'function',
              function: {
                name: memory || sessionTool,
                arguments: JSON.stringify(sessionTool ? sessionArgs : args),
              },
            },
          ],
        }
      : {
          content:
            last.role === 'tool' && String(previousTool ?? '').startsWith('memo_')
              ? previousTool === 'memo_update'
                ? 'Memo memo_update ' + messages.at(-2)?.tool_calls?.[0]?.id + ' done'
                : 'Memo ' + previousTool + ' done'
              : historyRead
                ? 'Found the private greeting'
                : 'Local answer ' + calls.length,
        }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify({
      choices: [
        {
          finish_reason:
            command ||
            memory ||
            sessionTool ||
            memoTask ||
            memoResume ||
            memoFinish ||
            memoUpdateNotes ||
            memoClearNotes ||
            memoInvalidTitle ||
            a2aFanout ||
            fanoutContacts.length === 3 ||
            (guestHello && last.content === 'hello 甲') ||
            guestRead
              ? 'tool_calls'
              : 'stop',
          message,
        },
      ],
      usage: { completion_tokens: 3, prompt_tokens: 20 },
    }),
  )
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
  const help = execFileSync(join(bin, 'friday-chat'), ['--help'], {
    env,
    cwd: scratch,
    encoding: 'utf8',
  })
  assert.match(help, /--no-open/)
  return join(bin, 'friday-chat')
}

async function openProfile(browser, origin, entry = origin, storageState) {
  const context = await browser.newContext({ serviceWorkers: 'block', storageState })
  await mirror(context)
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
      (req.postData()?.includes(providerKey) && url.pathname !== '/local/v1/plugins/model')
    ) {
      failures.push('Provider credential sent outside the model plugin endpoint')
      return route.abort()
    }
    if (url.pathname.endsWith('/v1/run')) {
      sessions.push({ id: req.postDataJSON().session, path: url.pathname })
    }
    if (url.pathname.endsWith('/v1/approve')) approvals.push(req.postDataJSON())
    return route.continue()
  })
  const html = await (await fetch(origin)).text()
  const relay = html.match(
    /<meta name="friday-relay" content="(ws:\/\/127\.0\.0\.1:\d+\/relay)">/,
  )?.[1]
  assert(relay, 'A runtime-owned relay must have its own loopback port')
  await context.routeWebSocket(
    (url) => url.href !== relay,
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
    'Settings exposed provider credentials',
  )
  return state
}

async function send(page, prompt, expected) {
  await submit(page, '消息', prompt)
  await message(page, 'Local answer ' + expected).waitFor()
  assert.equal(calls.length, expected)
  assert.equal(await page.getByText(/中断|失败。|操作可能已执行/).count(), 0)
}
async function checkFailedTool(page) {
  // Only visible rows are mounted. Select the action immediately above this reply.
  const answer = message(page, 'Local answer 12')
  await answer.waitFor()
  const { y } = await answer.boundingBox()
  const actions = button(page, '查看执行过程')
  const index = await actions.evaluateAll(
    (buttons, top) =>
      buttons
        .map((el, i) => ({ i, gap: top - el.getBoundingClientRect().bottom }))
        .filter(({ gap }) => gap >= 0)
        .sort((a, b) => a.gap - b.gap)[0]?.i,
    y,
  )
  assert.notEqual(index, undefined)
  await actions.nth(index).click()
  await page.getByRole('button', { name: /^展开工具结果 · .*，失败$/ }).click()
  await page
    .locator('#layer')
    .getByText(/UNAVAILABLE/)
    .first()
    .waitFor()
  await button(page, '关闭').click()
}
const ticket = (output) => output.match(/http:\/\/localhost:\d+\/#\/link\?ticket=[a-f0-9-]+/)[0]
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
    await test(origin, String(output), async () => {
      const stopped = once(child, 'exit', { signal: AbortSignal.timeout(5000) })
      child.kill()
      await stopped
      await assert.rejects(fetch(origin))
    })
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
  env.FRIDAY_BEING_CRITIC_TOKENS = '0'
  await launch(executable, env, async (origin, output) => {
    const { page, initial } = await openProfile(browser, origin, ticket(output))
    assert.deepEqual(initial, { sessions: true, agents: [firstAgent] })
    await button(page, '模型').click()
    await fill(page, 'Base URL', baseURL)
    await fill(page, '模型名称', model)
    await fillAfter(page, 'Base URL', providerKey)
    await stateAfter(page, 'state', () => button(page, '保存并启用').click())
    await row(page, 'Friday').click()
    await send(page, 'hello', 1)
    assert.deepEqual(
      calls[0].body.tools.map((t) => t.function.name),
      [
        'fs_write',
        'fs_read',
        'fs_edit',
        'fs_apply_patch',
        'fs_grep',
        'fs_glob',
        'fs_list',
        'sandbox_exec',
        'contact_list',
        'contact_send',
        'contact_check',
        'org_relations',
        'chat_subsessions_archive',
        'chat_subsessions_restore',
        'memory_read',
        'memory_remember',
        'introspect',
        'session_list',
        'session_read',
        'session_members',
        'memo_add',
        'memo_list',
        'memo_get',
        'memo_update',
        'memo_done',
        'memo_archive',
        'memo_restore',
        'memo_remove',
        'memo_search',
        'group_create',
        'group_add',
        'group_send',
        'group_read',
        'group_members',
      ],
    )
    assert.equal(calls[0].auth, 'Bearer ' + providerKey)
    await button(page, '新建聊天').first().click()
    await button(page, '新建 Being').click()
    await fill(page, '名字', extra.name)
    await fill(page, '性别', extra.gender)
    await fill(page, '角色设定', extra.persona)
    const result = await stateAfter(page, 'agents', () => button(page, '保存并聊天').click())
    const id = result.agents[1].id
    assert.deepEqual(result.agents[1], { id, ...extra, model })
    await send(page, 'save', 3)
    const baseTools = (tools) => tools.filter((tool) => !tool.function.name.startsWith('group_'))
    assert.deepEqual(baseTools(calls[1].body.tools), baseTools(calls[0].body.tools))
    assert(calls[1].body.messages[0].content.includes(extra.persona))
    assert.match(calls[2].body.messages.at(-1).content, /Saved as a private claim/)
    const directory = await stateAfter(page, 'organization', () => button(page, '组织架构').click())
    assert(directory.members.some((member) => member.id === 'owner' && member.parent === null))
    assert.equal(directory.members.find((member) => member.id === id).parent, 'owner')
    const author = page.getByText(extra.name + ' · Being', { exact: true })
    const manager = page.getByText('Friday · Being', { exact: true })
    await author.waitFor()
    await manager.waitFor()
    const source = await author.boundingBox()
    const target = await manager.boundingBox()
    const moved = await stateAfter(page, 'organization', async () => {
      await page.mouse.move(source.x + 3, source.y + source.height / 2)
      await page.mouse.down()
      await page.mouse.move(target.x + 3, target.y + target.height / 2, { steps: 8 })
      await page.waitForFunction(
        ({ label, x }) =>
          [...document.querySelectorAll('#layer p')].some(
            (item) =>
              item.textContent === label && Math.abs(item.getBoundingClientRect().left - x) < 4,
          ),
        { label: extra.name + ' · Being', x: target.x },
      )
      await page.mouse.up()
    })
    assert.equal(moved.members.find((member) => member.id === id).parent, 'default')
    await button(page, '关闭').click()

    const { boards } = await stateAfter(page, 'boards', () => button(page, '主页').click())
    assert.equal(boards[1].board.data.being.budget.interactive, '无限')
    await page.getByRole('img', { name: /^愉悦度 \d+$/ }).waitFor()
    await page.getByText('唤醒度', { exact: true }).waitFor()
    await page.getByText('掌控感', { exact: true }).waitFor()
    await page.getByText('目标推理强度 · 中', { exact: true }).waitFor()
    assert.equal(calls[1].body.reasoning_effort, 'medium')
    assert.equal(calls[2].body.reasoning_effort, 'medium')
    await button(page, '记忆').click()
    await page.getByText('Train to Suzhou', { exact: true }).waitFor()
    await button(page, '梦境').click()
    await page.getByText('暂无睡眠或做梦记录').waitFor()
    const guest = await fetch(origin + '/local/v1/state', {
      method: 'POST',
      headers: {
        origin,
        authorization: 'Bearer ' + randomUUID(),
        'content-type': 'application/json',
      },
      body: '{}',
    })
    assert.equal(guest.status, 403)
    restart = {
      port: Number(new URL(origin).port),
      storage: await page.context().storageState(),
      id,
    }
    assert(!JSON.stringify(restart).includes(providerKey))
  })
  // Optional local check with the installed Friday Being CLI. This command never sends a turn.
  if (process.env.CHECK_BEING_CLI) {
    const output = execFileSync('friday-being', ['memory'], {
      cwd: scratch,
      env: { ...env, FRIDAY_BEING_NAME: extra.name },
      encoding: 'utf8',
    })
    assert.equal(JSON.parse(output)[0].label, 'Weekend')
  }
  await launch(
    executable,
    env,
    async (origin) => {
      const { page, initial } = await openProfile(browser, origin, origin, restart.storage)
      assert.equal(initial.agents[1].id, restart.id)
      await row(page, extra.name).click()
      await message(page, 'Local answer 3').waitFor()
      await send(page, 'recall', 5)
      assert(calls[3].body.messages.at(-2).content.includes('Weekend'))
      assert(!JSON.stringify(calls[3].body.messages).includes('Train to Suzhou'))
      assert(calls[4].body.messages.at(-1).content.includes('Train to Suzhou'))
      assert.equal(sessions[1].id, sessions[2].id)
    },
    restart.port,
  )
  // A new environment key requires a fresh runtime process, as when the desktop app restarts.
  try {
    execFileSync(
      join(prefix, 'lib/node_modules/@kinyo/chat/dist/being.mjs'),
      ['shutdown'],
      { cwd: scratch, env, stdio: 'ignore', timeout: 5000 },
    )
  } catch {}
  await mkdir(join(scratch, '.friday'), { recursive: true })
  await rm(join(scratch, '.friday', 'being', 'model.json'), { force: true })
  await writeFile(
    join(scratch, '.friday', 'config.json'),
    JSON.stringify({
      provider: {
        type: 'openai-compatible',
        baseURL,
        model: linkedModel,
        stream: false,
        tokenParameter: 'max_tokens',
        apiKeyEnv: 'FRIDAY_API_KEY',
      },
    }),
    { mode: 0o600 },
  )
  await launch(
    executable,
    { ...env, FRIDAY_API_KEY: linkedKey },
    async (origin, output, stopHTTP) => {
      const { page, initial } = await openProfile(browser, origin, ticket(output))
      assert.equal(initial.agents[0].model, linkedModel)
      assert.equal(initial.agents[1].model, linkedModel)
      assert.equal(initial.agents[1].name, extra.name)
      await row(page, 'Friday').click()
      await send(page, 'hello again', 6)
      assert.equal(calls.at(-1).auth, 'Bearer ' + linkedKey)
      assert(!JSON.stringify(calls.at(-1)).includes('Weekend'))
      await send(page, 'lookup directory', 8)
      const directory = JSON.parse(calls[7].body.messages.at(-1).content)
      assert.equal(directory.status, 'directory')
      assert.deepEqual(directory.entries, [])
      await send(page, 'Show the working directory', 10)
      assert(calls[9].body.messages.at(-1).content.includes(scratch))
      assert.deepEqual(approvals, [])
      await send(page, 'missing note', 12)
      const failure = calls[11].body.messages.at(-1)
      assert.equal(failure.tool_call_id, 'call1')
      assert.equal(JSON.parse(failure.content).error.code, 'UNAVAILABLE')
      await checkFailedTool(page)
      for (const allow of [true, false]) {
        await submit(page, '消息', 'Print a test message')
        await message(page, terminalNote).waitFor()
        assert.equal(calls.length, allow ? 13 : 15)
        await button(page, allow ? '允许一次' : '拒绝').click()
        if (allow) {
          await message(page, 'Local answer 14').waitFor()
          assert.match(calls[13].body.messages.at(-1).content, /approved/)
        } else {
          await message(page, declined).waitFor()
          assert.equal(calls.length, 15)
        }
      }
      await button(page, '主页').click()
      await button(page, '梦境').click()
      await page.getByText(/· 后台做梦$/).waitFor()
      assert.equal(calls.length, 15)
      await button(page, '关闭').click()
      // Bring the Being online and talk to it through the encrypted relay instead of the local API.
      const runs = sessions.length
      await button(page, 'Being 联系人').click()
      await button(page, '添加到我的私信').click()
      await page.getByText('加密通信可用', { exact: true }).waitFor()
      await button(page, '关闭').click()
      await button(page, 'Friday · 私信').click()
      await submit(page, '消息', 'Private hello')
      await message(page, 'Local answer 16').waitFor()
      // A shared Body asks its owner in this conversation before it runs a command.
      await submit(page, '消息', 'Print a test message')
      await button(page, '允许这一次').click()
      await message(page, 'Local answer 18').waitFor()
      assert.match(calls[17].body.messages.at(-1).content, /approved/)
      await page.locator('#stage p').filter({ hasText: '已允许' }).first().waitFor()
      assert.equal(sessions.length, runs)
      await page.reload()
      await row(page, 'Friday').click()
      await message(page, declined).waitFor()
      // Only messages on screen are mirrored, so scroll back a little to the earlier failure.
      await page.mouse.move(700, 350)
      await page.mouse.wheel(0, -200)
      await checkFailedTool(page)
      await message(page, 'Local answer 12').waitFor()
      await submit(page, '消息', 'Who messaged you?')
      await message(page, 'Found the private greeting').waitFor()
      const history = JSON.parse(calls[20].body.messages.at(-1).content)
      assert(history.messages.some((item) => item.role === 'user' && item.text === 'Private hello'))
      console.log('PASS  Native Being reads its private inbox from another Chat conversation')
      // Memo working memory through the real page, model loop, Being runtime and SQLite store.
      const memoStart = calls.length
      await submit(page, '消息', 'memo task')
      await message(page, 'Memo memo_add done').waitFor()
      const memoTaskCall = calls.slice(memoStart).find((call) =>
        call.body.messages.some((item) => item.role === 'user' && item.content === 'memo task'),
      )
      const taskSystem = memoTaskCall.body.messages[0]
      assert.equal(taskSystem.role, 'system')
      assert(taskSystem.content.includes('MEMO POLICY'))
      assert(taskSystem.content.includes('RAM'))
      assert(taskSystem.content.includes('硬盘'))
      assert(memoTaskCall.body.messages.slice(1).every((item) => !String(item.content ?? '').includes('MEMO POLICY')))
      assert(memoTaskCall.body.tools.some((tool) => tool.function.name === 'memo_add'))
      assert(calls.slice(memoStart).some((call) => call.body.messages.some((item) => item.role === 'assistant' && item.tool_calls?.some((tool) => tool.function.name === 'memo_add'))))
      assert(calls.slice(memoStart).some((call) => call.body.messages[0].role === 'system' && call.body.messages[0].content.includes('memo:')))
      const memoFile = join(scratch, '.friday', 'being', 'memo.sqlite')
      const memoDb = new DatabaseSync(memoFile)
      const rows = () => memoDb.prepare("SELECT id,being,status,title FROM memos WHERE title='Plan weekend trip'").all()
      assert.equal(rows().length, 1)
      assert.equal(rows()[0].status, 'todo')
      await button(page, '主页').click()
      await button(page, '记忆').click()
      await page.getByText('手头备忘 · 1', { exact: true }).waitFor()
      await page.getByText('Plan weekend trip', { exact: true }).waitFor()
      await page.getByText('todo · P4', { exact: true }).waitFor()
      await button(page, '关闭').click()
      await row(page, 'Friday').click()

      const updateStart = calls.length
      await submit(page, '消息', 'memo update notes')
      await message(page, 'Memo memo_update memo4 done').waitFor()
      assert.equal(
        memoDb.prepare("SELECT notes FROM memos WHERE title='Plan weekend trip'").get().notes,
        'Updated notes',
      )
      assert(
        calls.slice(updateStart).some((call) =>
          call.body.messages.some((item) =>
            item.tool_calls?.some((tool) => {
              if (tool.function.name !== 'memo_update') return false
              const args = JSON.parse(tool.function.arguments)
              return args.id === rows()[0].id && args.notes === 'Updated notes' && args.title === undefined
            }),
          ),
        ),
      )
      const invalidStart = calls.length
      await submit(page, '消息', 'memo invalid title')
      await message(page, 'Memo memo_update memo5 done').waitFor()
      const invalidResult = calls
        .slice(invalidStart)
        .flatMap((call) => call.body.messages)
        .find((item) => item.role === 'tool' && item.tool_call_id === 'memo5')
      assert(invalidResult, 'memo_update error result reached the model')
      const invalidBody = JSON.parse(invalidResult.content)
      assert.equal(invalidBody.ok, false)
      assert.equal(invalidBody.error.tool, 'memo.update')
      assert.equal(invalidBody.error.field, 'title')
      assert(invalidBody.error.message.includes('must not be empty'))
      assert.equal(
        memoDb.prepare("SELECT notes FROM memos WHERE title='Plan weekend trip'").get().notes,
        'Updated notes',
      )
      await submit(page, '消息', 'memo clear notes')
      await message(page, 'Memo memo_update memo6 done').waitFor()
      assert.equal(
        memoDb.prepare("SELECT notes FROM memos WHERE title='Plan weekend trip'").get().notes,
        '',
      )
      console.log('PASS  Real Chat page memo.update notes/clear and detailed tool errors')

      const resumeStart = calls.length
      await submit(page, '消息', 'memo resume')
      await message(page, 'Memo memo_list done').waitFor()
      const resumeCall = calls.slice(resumeStart).find((call) =>
        call.body.messages.some((item) => item.role === 'user' && item.content === 'memo resume'),
      )
      const resumeSystem = resumeCall.body.messages[0]
      assert.equal(resumeSystem.role, 'system')
      assert(resumeSystem.content.includes('MEMO POLICY'))
      assert(resumeSystem.content.includes('RAM'))
      assert(resumeSystem.content.includes('硬盘'))
      assert(resumeSystem.content.includes('memo:'))
      assert(resumeCall.body.messages.slice(1).every((item) => !String(item.content ?? '').includes('MEMO POLICY') && !String(item.content ?? '').includes('memo:')))
      assert(calls.slice(resumeStart).some((call) => call.body.messages.some((item) => item.role === 'assistant' && item.tool_calls?.some((tool) => tool.function.name === 'memo_list'))))

      const finishStart = calls.length
      await submit(page, '消息', 'memo finish')
      await message(page, 'Memo memo_done done').waitFor()
      assert(calls.slice(finishStart).some((call) => call.body.messages.some((item) => item.role === 'assistant' && item.tool_calls?.some((tool) => tool.function.name === 'memo_done'))))
      assert.equal(rows()[0].status, 'done')
      memoDb.close()
      const traceDb = new DatabaseSync(join(scratch, '.friday', 'being', 'lifecycle.sqlite'))
      const traceTypes = traceDb.prepare("SELECT DISTINCT type FROM lifecycle_events_v1 WHERE being='Friday' AND type LIKE 'memo.%'").all().map((row) => row.type)
      traceDb.close()
      assert(traceTypes.includes('memo.add'))
      assert(traceTypes.includes('memo.done'))
      console.log('PASS  Real Chat page memo flow: policy/active prompt, memo.add/list/done, memo.sqlite and trace')
      // New Being: the sidebar shows one Being row and never promotes its local session to top level.
      await button(page, '新建聊天').first().click()
      await button(page, '新建 Being').click()
      await fill(page, '名字', '星期五')
      await stateAfter(page, 'agents', () => button(page, '保存并聊天').click())
      const helloCall = calls.length + 1
      await submit(page, '消息', '你好')
      await message(page, 'Local answer ' + helloCall).waitFor()
      assert.equal(await page.getByRole('button', { name: /^星期五，/ }).count(), 1)
      assert.equal(await page.getByRole('button', { name: /^你好，/ }).count(), 0)
      await page.reload()
      await row(page, '星期五').waitFor()
      assert.equal(await page.getByRole('button', { name: /^星期五，/ }).count(), 1)
      assert.equal(await page.getByRole('button', { name: /^你好，/ }).count(), 0)
      await row(page, '星期五').click()
      await message(page, '你好').waitFor()

      // Delete a Being from its settings with the second confirmation; other Beings stay.
      await button(page, '新建聊天').first().click()
      await button(page, '新建 Being').click()
      await fill(page, '名字', '临时')
      const created = await stateAfter(page, 'agents', () => button(page, '保存并聊天').click())
      const tempId = created.agents.at(-1).id
      const tempCall = calls.length + 1
      await submit(page, '消息', '你好')
      await message(page, 'Local answer ' + tempCall).waitFor()
      assert.equal(await page.getByRole('button', { name: /^临时，/ }).count(), 1)
      assert.equal(await page.getByRole('button', { name: /^你好，/ }).count(), 0)
      await button(page, 'Being 设置').click()
      await page.mouse.move(640, 400)
      await page.mouse.wheel(0, 3000)
      await page.waitForTimeout(300)
      await button(page, '删除 Being').click()
      await page.locator('#layer').getByText(/确定永久删除「临时」/).first().waitFor()
      await page.locator('#layer').getByText(/此操作不可恢复/).first().waitFor()
      await button(page, '确认删除').click()
      await page.getByRole('button', { name: /^临时，/ }).waitFor({ state: 'detached' })
      assert.equal(await page.getByRole('button', { name: /^临时，/ }).count(), 0)
      assert.equal(await page.getByRole('button', { name: /^星期五，/ }).count(), 1)
      assert.equal(await page.getByRole('button', { name: /^小满，/ }).count(), 1)
      assert.equal(await page.getByRole('button', { name: /^Friday，/ }).count(), 1)
      const agentDb = new DatabaseSync(join(home, 'agent.db'))
      assert.equal(agentDb.prepare('SELECT count(*) AS n FROM agents WHERE id=?').get(tempId).n, 0)
      assert.equal(agentDb.prepare('SELECT count(*) AS n FROM chat_sessions WHERE agent=?').get(tempId).n, 0)
      agentDb.close()
      console.log('PASS  Owner deletes a Being from settings; Chat rows and Being data are cleaned')
      await row(page, 'Friday · 私信').click()
      await stopHTTP()
      await submit(page, '消息', 'Still online?')
      await message(page, 'Local answer 36').waitFor()
      console.log('PASS  New Being local session stays nested under its Being after send and reload')
      console.log('PASS  Encrypted round trip after the Chat process exited')

    },
  )
  if (process.env.CHECK_BEING_CLI) {
    // The CLI and Chat share the authenticated mailbox and its tool plugins.
    const cli = spawn('friday-being', ['run', 'hello again'], {
      cwd: scratch,
      env: { ...env, FRIDAY_API_KEY: linkedKey },
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    const [code] = await once(cli, 'exit', { signal: AbortSignal.timeout(12000) })
    assert.equal(code, 0)
    assert.equal(calls.length, 37)
    assert.deepEqual(calls[36], calls[5])
    console.log('PASS  Identical Chat and CLI requests to the mock provider')
  }
  const expandAll = async (page) => {
    while ((await page.getByRole('button', { name: '展开子会话', exact: true }).count()) > 0)
      await page.getByRole('button', { name: '展开子会话', exact: true }).first().click()
  }
  const checkA2ASidebar = async (page) => {
    await waitFor(async () => (await page.getByRole('button', { name: '展开子会话', exact: true }).count()) === 4)
    // First expandable Being is Friday: exactly 3 A2A children, one per subordinate.
    const clickFirstExpand = async () => {
      await waitFor(async () => (await page.getByRole('button', { name: '展开子会话', exact: true }).count()) > 0)
      const target = page.getByRole('button', { name: '展开子会话', exact: true }).first()
      await target.evaluate((el) => el.click())
    }
    const children = () => page.getByRole('button', { name: /^Greet subordinate/ }).count()
    await clickFirstExpand()
    await waitFor(async () => (await children()) === 3)
    // Collapse Friday, then each of the 3 subordinate rows shows exactly its one A2A child.
    await page.getByRole('button', { name: '收起子会话', exact: true }).first().evaluate((el) => el.click())
    await waitFor(async () => (await children()) === 0)
    for (const total of [1, 2, 3]) {
      const expand = page.getByRole('button', { name: '展开子会话', exact: true }).last()
      await expand.evaluate((el) => el.click())
      await waitFor(async () => (await children()) === total)
    }
  }
  await launch(
    executable,
    { ...env, FRIDAY_API_KEY: linkedKey },
    async (origin, output, stopHTTP) => {
      const { page } = await openProfile(browser, origin, ticket(output))
      for (const name of ['甲', '乙', '丙']) {
        await button(page, '新建聊天').first().click()
        await button(page, '新建 Being').click()
        await fill(page, '名字', name)
        await stateAfter(page, 'agents', () => button(page, '保存并聊天').click())
      }
      await row(page, 'Friday').click()
      const before = calls.length
      await submit(page, '消息', 'a2a fanout')
      for (let i = 0; i < 3; i++) {
        await waitFor(async () => (await page.getByRole('button', { name: '允许一次', exact: true }).count()) === 1)
        await button(page, '允许一次').click()
      }
      await waitFor(() =>
        ['fan1', 'fan2', 'fan3'].every((id) =>
          calls.slice(before).some((call) =>
            call.body.messages.some((item) => item.role === 'tool' && item.tool_call_id === id),
          ),
        ),
      )
      await checkA2ASidebar(page)
      // Open/read, rename, stop and archive/restore a canonical A2A session.
      const guestCall = (name) =>
        calls
          .slice(before)
          .find(
            (call) =>
              call.body.messages.at(-1)?.role === 'user' &&
              call.body.messages.at(-1)?.content === 'hello ' + name,
          )
      const toolNames = (call) => call.body.tools.map((tool) => tool.function.name)
      const jia = guestCall('甲')
      assert(jia, '甲 received the A2A turn')
      for (const tool of [
        'fs_read',
        'fs_write',
        'fs_edit',
        'fs_apply_patch',
        'fs_grep',
        'fs_glob',
        'fs_list',
        'sandbox_exec',
      ])
        assert(toolNames(jia).includes(tool), '甲 local peer tool ' + tool)
      for (const name of ['乙', '丙']) {
        const peer = guestCall(name)
        assert(peer, name + ' received the A2A turn')
        assert(!toolNames(peer).some((tool) => tool.startsWith('fs_') || tool === 'sandbox_exec'))
      }
      const readResult = calls
        .slice(before)
        .flatMap((call) => call.body.messages)
        .find((item) => item.role === 'tool' && item.tool_call_id === 'guest-read')
      assert(readResult && readResult.content.includes(a2aNote))
      const execResult = calls
        .slice(before)
        .flatMap((call) => call.body.messages)
        .find((item) => item.role === 'tool' && item.tool_call_id === 'guest-exec')
      assert(execResult && execResult.content.includes('a2a-ok'))
      await page.getByRole('button', { name: /^Greet subordinate/ }).first().click()
      await page.getByRole('heading', { name: 'Greet subordinate', exact: true }).waitFor()
      await message(page, 'hello ').waitFor()
      await button(page, '重命名').click()
      await fill(page, '会话名称', '下属会话一')
      await button(page, '保存').click()
      await page.getByRole('heading', { name: '下属会话一', exact: true }).waitFor()
      await button(page, '停止').click()
      await page.waitForTimeout(200)
      assert.equal(await page.getByText('停止失败', { exact: true }).count(), 0)
      await button(page, '清理').click()
      await button(page, '查看已归档会话').click()
      await button(page, '恢复 下属会话一').click()
      await waitFor(async () => (await page.getByRole('button', { name: '恢复 下属会话一', exact: true }).count()) === 0)
      await page.reload()
      await row(page, 'Friday').waitFor()
      await checkA2ASidebar(page)
      console.log('PASS  Real A2A sessions dedupe under Friday (3) and each subordinate (1); actions work')
    },
  )
  await launch(
    executable,
    { ...env, FRIDAY_API_KEY: linkedKey },
    async (origin, output) => {
      const { page } = await openProfile(browser, origin, ticket(output))
      await row(page, 'Friday').waitFor()
      await checkA2ASidebar(page)
      console.log('PASS  A2A sidebar stays deduped after Chat restart')
    },
  )
  assert.deepEqual(
    approvals.map((a) => a.allow),
    [true, false, true, true, true],
  )
  assert.deepEqual(failures, [])
  console.log(
    'PASS  Offline install, paired browser, native Being creation, shared Body, approvals, encrypted Being messages, signed consent, memory tools, status, restart, transcript recovery, configured model and isolation',
  )
} finally {
  await browser?.close()
  provider.closeAllConnections()
  provider.close()
  try {
    execFileSync(
      process.execPath,
      [join(prefix, 'lib/node_modules/@kinyo/chat/dist/being.mjs'), 'shutdown'],
      { cwd: scratch, env, stdio: 'ignore', timeout: 5000 },
    )
  } catch {}
  await rm(scratch, { recursive: true, force: true })
}
