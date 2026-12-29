import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

const topic = '第一次社区读书会怎么安排？'
const roles = ['活动策划', '社区运营']
const reasoning = 'private reasoning ' + randomUUID()
const proposals = [
  '周六下午在社区书店办一场，限 12 人，每人带一本喜欢的书。',
  '报名时征集讨论话题，现场按兴趣分成三桌，每桌 4 人。',
]
const review = '分桌容易错过其他人的想法，建议最后留 10 分钟分享。'
const summary =
  '周三发布招募，报名时收集话题。周六下午在社区书店见，12 人分三桌聊书，最后用 10 分钟交流各桌的收获。'

async function screenshot(page, name) {
  const directory = process.env.FRIDAY_SMOKE_SHOTS
  if (!directory) return
  assert(isAbsolute(directory), 'FRIDAY_SMOKE_SHOTS must be an absolute directory')
  await mkdir(directory, { recursive: true })
  await page.mouse.move(0, 0)
  await page.screenshot({
    path: join(directory, 'collaboration-' + name + '.png'),
    animations: 'disabled',
  })
}

async function checkWidth(dialog) {
  assert(
    await dialog.evaluate((element) => {
      const box = element.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && element.scrollWidth <= element.clientWidth
    }),
    'Discussion overflows the viewport',
  )
}

export function collaborationSmoke({ profiles, model, key, calls, secrets }) {
  const gate = new EventEmitter()
  const pending = []
  let phase = 'off'
  const speaker = (body) =>
    profiles.findIndex(({ name }) => body.messages[0].content.includes(name))

  // Hold both proposals until the browser cancels. The retry uses ordinary JSON completions.
  function respond(body, res) {
    if (phase === 'off') return false
    if (phase === 'hold') {
      pending.push(res)
      if (pending.length === 2) gate.emit('ready')
    } else {
      const { stage } = JSON.parse(body.messages[1].content)
      const answers = { proposal: proposals, review: [review, '[PASS]'], summary: [summary] }
      const content = '<think>' + reasoning + '</think>' + answers[stage][speaker(body)]
      const message = { content, reasoning_content: reasoning }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      )
    }
    return true
  }

  async function exercise(page, friendId, ticket) {
    const previous = calls.length
    const markers = [
      ...secrets,
      key,
      ticket,
      reasoning,
      'reasoning_content',
      'Local answer',
      'sandbox_exec',
      'sandbox.exec',
      'fs_read',
      'fs_write',
      'fs.read',
      'fs.write',
      ...profiles.flatMap((p) => [p.memory, p.persona, p.gender]),
      ...calls.flatMap(({ body }) =>
        body.messages.filter((m) => m.role === 'user').map((m) => m.content),
      ),
    ]
    function checkPrivacy(value) {
      const serialized = JSON.stringify(value)
      assert(
        !markers.some((marker) => serialized.includes(marker)),
        'Private data entered the discussion',
      )
    }

    const ids = ['default', friendId]
    const members = ids.map((id, i) => ({ id, role: roles[i] }))
    const desktop = { width: 1440, height: 1000 }
    const mobile = { width: 390, height: 844 }
    // Return to the conversation list without clearing either member's private history.
    await page.setViewportSize(mobile)
    await page.getByRole('button', { name: '返回', exact: true }).click()
    await page.setViewportSize(desktop)
    await page.locator('.side-head button[aria-label="新建聊天"]').click()
    await page.getByTestId('collaborate').click()
    const dialog = page.getByRole('dialog', { name: '协作讨论' })
    const budget = dialog.getByTestId('collaboration-budget')
    const start = dialog.getByTestId('collaboration-start')
    await dialog.getByTestId('collaboration-topic').fill(topic)
    for (const [i, role] of roles.entries()) {
      assert(await dialog.getByTestId('collaboration-member').nth(i).isChecked())
      await dialog.getByTestId('collaboration-role').nth(i).fill(role)
    }
    assert.equal(await dialog.getByTestId('collaboration-summary').inputValue(), ids[0])
    await budget.press('End')
    assert.equal(await budget.inputValue(), '5')
    await budget.blur()
    await checkWidth(dialog)
    await screenshot(page, 'composer')

    async function submit() {
      const [response] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === '/local/v1/collaborate'),
        start.click(),
      ])
      assert.equal(response.status(), 200)
      const request = response.request()
      assert.equal(request.method(), 'POST')
      const token = (await request.headerValue('authorization'))?.split(' ')[1]
      assert(token)
      markers.push(token)
      const { id, ...input } = request.postDataJSON()
      assert.deepEqual(input, { topic, members, budget: 5 })
      return id
    }
    phase = 'hold'
    const [stopped] = await Promise.all([
      submit(),
      once(gate, 'ready', { signal: AbortSignal.timeout(10_000) }),
    ])
    await Promise.all([
      ...pending.map((res) => once(res, 'close', { signal: AbortSignal.timeout(10_000) })),
      dialog.getByTestId('collaboration-stop').click(),
    ])
    await dialog.getByText('已停止讨论').waitFor()
    assert.equal(calls.length - previous, 2)

    await page.setViewportSize(mobile)
    await dialog.getByRole('button', { name: '调整重试' }).click()
    await checkWidth(dialog)
    assert.equal(await budget.inputValue(), '5')
    const retry = calls.length
    phase = 'answer'
    // Chromium can discard the network log after the UI cancels its reader at "done".
    // Observe a copy only on retry so the cancellation test uses the original stream.
    const capture = await page.evaluateHandle(() => {
      const send = window.fetch
      let text
      window.fetch = async (...args) => {
        const response = await send(...args)
        if (new URL(response.url).pathname === '/local/v1/collaborate') {
          window.fetch = send
          text = response.clone().text()
        }
        return response
      }
      return () => text
    })
    const id = await submit()
    assert.notEqual(id, stopped)
    await dialog.getByTestId('collaboration-final').filter({ hasText: summary }).waitFor()
    await dialog.getByText('讨论结束').waitFor()
    await checkWidth(dialog)
    const visible = await dialog.innerText()
    checkPrivacy(visible)
    for (const text of [...proposals, review, summary, '本轮未发言', '15 tokens'])
      assert(visible.includes(text))
    assert((await dialog.getByTestId('collaboration-final').innerText()).includes(profiles[0].name))
    assert(!visible.includes('[PASS]'))
    await dialog.getByTestId('collaboration-final').scrollIntoViewIfNeeded()
    await screenshot(page, 'mobile')
    await page.setViewportSize(desktop)
    await checkWidth(dialog)
    await screenshot(page, 'desktop')
    const wire = await capture.evaluate((read) => read())
    await capture.dispose()
    checkPrivacy(wire)
    const events = wire
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    const stages = [
      { stage: 'proposal', agent: ids[0] },
      { stage: 'proposal', agent: ids[1] },
      { stage: 'review', agent: ids[0], target: ids[1] },
      { stage: 'review', agent: ids[1], target: ids[0] },
      { stage: 'summary', agent: ids[0] },
    ]
    assert.deepEqual(events[0], { type: 'start', id, budget: 5 })
    assert.equal(events.length, 2 + 2 * stages.length)
    assert.deepEqual(
      events.filter((e) => e.type === 'working'),
      stages.map((item) => ({ type: 'working', ...item })),
    )
    const published = [...proposals, review, null, summary]
    const completed = events.filter((e) => e.type === 'post' || e.type === 'pass')
    assert.deepEqual(
      completed.map((e) => e.stage),
      stages.map((e) => e.stage),
    )
    // Concurrent posts can finish in either order. Match by author and stage.
    assert.deepEqual(
      stages.map(({ stage, agent }) =>
        completed.find((e) => e.stage === stage && e.agent === agent),
      ),
      stages.map((item, i) =>
        published[i] ? { type: 'post', ...item, text: published[i] } : { type: 'pass', ...item },
      ),
    )
    assert.equal(calls.length - retry, 5)
    assert.deepEqual(events.at(-1), { type: 'done', calls: calls.length - retry, used: 15 })

    // Local identifiers belong on the browser stream, never in provider requests.
    markers.push(id, stopped, friendId)
    // Check the requests received by the provider, including the cancelled round.
    const posts = proposals.map((text, i) => ({ stage: 'proposal', agent: profiles[i].name, text }))
    const comment = {
      stage: 'review',
      agent: profiles[0].name,
      target: profiles[1].name,
      text: review,
    }
    const observed = []
    for (const { body, auth, path } of calls.slice(previous)) {
      checkPrivacy(body)
      assert.equal(path, '/v1/chat/completions')
      assert.equal(auth, 'Bearer ' + key)
      assert.equal(body.model, model)
      assert.equal(body.stream, false)
      assert.equal(body.max_completion_tokens, 1024)
      assert.equal(body.tools, undefined)
      assert.deepEqual(
        body.messages.map((m) => m.role),
        ['system', 'user'],
      )
      const i = speaker(body)
      assert.notEqual(i, -1)
      assert(body.messages[0].content.includes(roles[i]))
      assert(!body.messages[0].content.includes(roles[1 - i]))
      const payload = JSON.parse(body.messages[1].content)
      const { stage } = payload
      observed.push(stage + ':' + ids[i])
      const shared = { proposal: [], review: [posts[1 - i]], summary: [...posts, comment] }
      assert.deepEqual(payload, { stage, topic, posts: shared[stage] })
    }
    // Parallel requests may arrive in either order within a stage.
    const expected = stages.map(({ stage, agent }) => stage + ':' + agent)
    assert.deepEqual(observed.slice(0, 2).sort(), expected.slice(0, 2).sort())
    assert.deepEqual(observed.slice(2, 4).sort(), expected.slice(0, 2).sort())
    assert.deepEqual(observed.slice(4, 6).sort(), expected.slice(2, 4).sort())
    assert.equal(observed.at(-1), expected.at(-1))
    phase = 'off'
    await dialog.getByRole('button', { name: '新讨论' }).click()
    assert.equal(await dialog.getByTestId('collaboration-topic').inputValue(), '')
    return [topic, ...proposals, review, summary, reasoning]
  }
  return { respond, exercise }
}
