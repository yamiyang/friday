import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execSync } from 'node:child_process'
import { chromium } from 'playwright'
import { afterEach, expect, test } from 'vitest'
import { startChat } from '../server/host'

const clean: (() => unknown)[] = []
afterEach(async () => {
  while (clean.length) await clean.pop()!()
})
async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise((resolve) => server.close(resolve))
  return port
}

test('seven same-origin tabs share one boards stream and all load sessions', { timeout: 30000 }, async () => {
  const dist = join(process.cwd(), 'apps/pwa/dist')
  if (!existsSync(join(dist, 'index.html')))
    execSync('pnpm --filter @friday/pwa build', { stdio: 'ignore' })
  const root = await mkdtemp(join(tmpdir(), 'friday-multitab-'))
  clean.push(() => rm(root, { recursive: true, force: true }))
  const token = randomUUID()
  const owner = createHash('sha256').update(token).digest('hex')
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port
  const host = await startChat(
    {
      FRIDAY_PERSONAL: '1',
      HOST: '127.0.0.1',
      PORT: String(port),
      FRIDAY_CHAT_ORIGIN: base,
      FRIDAY_DB: join(root, 'data', 'messages.db'),
    },
    dist,
    { beingHome: root, binding: { owner } },
  )
  clean.push(() => host.close())
  const browser = await chromium.launch({ headless: true })
  clean.push(() => browser.close())
  const context = await browser.newContext()
  await context.addInitScript(
    ({ token }: { token: string }) => {
      localStorage.setItem('friday.personal.v1', token)
      ;(window as unknown as { fridaySemantics: boolean }).fridaySemantics = true
    },
    { token },
  )
  const failures: string[] = []
  let boards = 0
  const pages = await Promise.all(Array.from({ length: 7 }, () => context.newPage()))
  for (const [index, page] of pages.entries()) {
    page.on('console', (msg) => {
      if (msg.type() === 'error') failures.push(`console${index}: ${msg.text()}`)
    })
    page.on('pageerror', (error) => failures.push(`pageerror${index}: ${error.message}`))
    page.on('response', (response) => {
      if (response.url().includes('/local/v1/') && response.status() >= 400)
        failures.push(`http${index}: ${response.status()} ${response.url()}`)
    })
    page.on('request', (request) => {
      if (request.url().endsWith('/local/v1/boards') && request.method() === 'GET') boards++
    })
    await page.goto(base, { waitUntil: 'domcontentloaded' })
  }
  for (const [index, page] of pages.entries()) {
    try {
      await page.getByText('会话列表').waitFor({ timeout: 10000 })
      await page.getByText('Friday').first().waitFor({ timeout: 10000 })
    } catch (error) {
      console.log('TAB_FAILED', index, failures, (await page.locator('body').innerText()).slice(0, 500))
      throw error
    }
  }
  expect(boards).toBe(1)
  expect(failures).toEqual([])
})
