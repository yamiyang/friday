// Compare two real PWA builds with identical private, offline browser state.
import assert from 'node:assert/strict'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
const [before, output] = process.argv.slice(2)
assert(before && output, 'Pass a reference dist directory and an output directory')
const original = resolve(before)
const candidate = resolve('apps/pwa/dist')
const now = Date.UTC(2026, 4, 9, 8, 15)
const session = '81e82ed5-4444-4398-94cb-93614b353613'
const history = { session, preview: '一起看看刚才的结果', title: '周末出行计划', updatedAt: now }
const agents = ['Friday', '小满', 'Cedar'].map((name, i) => ({
  id: i ? session.slice(0, -1) + i : 'default',
  name,
  persona: '',
  gender: '',
}))
const parts = [
  {
    type: 'tool',
    id: 'example',
    name: 'memory.read',
    args: { ref: 'M2' },
    status: 'done',
    result: '星期天上午，去美术馆。',
  },
  { type: 'text', text: '记得。**周日上午**去美术馆。' },
]
const turns = [
  { message: '你好', parts: [{ type: 'text', text: '你好！今天想聊点什么？' }] },
  { message: '一起看看刚才的结果', parts },
].map((turn, i) => ({ ...turn, thinking: false, createdAt: now / 1000 + i * 60 }))
const weights = { direct: 0.68, verify: 0.12, explore: 0.2 }
const being = {
  at: now,
  life: { phase: 'awake', sleepHour: 3, timeZone: 'Asia/Shanghai', contacts: 23, rests: 3 },
  balance: { interactive: 120, maintenance: 32, pending: null },
  critic: { dailyTokens: 8192, remaining: 3500 },
  learned: [{ id: '01', label: '周末', text: '周日上午去美术馆', status: 'confirmed' }],
  links: [],
  recent: ['delivered', 'interrupted', 'delivered', 'stopped'].map((outcome) => ({
    finished: now,
    outcome,
    strategy: 'direct',
  })),
  state: {
    emotion: 'satisfaction',
    pleasure: 67,
    valence: 0.34,
    mood: 0.15,
    fatigue: 0.24,
    pressure: 0.06,
    reliability: 0.96,
    strategy: 'direct',
    lastTurn: 'delivered',
    drives: {
      rest: 0.24,
      curiosity: 0.42,
      conservation: 0.06,
      achievement: 0.23,
      affiliation: 0.46,
    },
    signals: {
      progress: 1,
      reward: 0.22,
      adaptation: 0.34,
      information: 0,
      social: 0,
      surprise: 0,
      cost: 2,
    },
    preferences: weights,
    tendencies: weights,
    alternatives: [{ strategy: 'direct', score: 0.68 }],
  },
  dreams: [{ id: 1, at: now }],
}
async function route(r, dir) {
  const url = new URL(r.request().url())
  if (url.origin !== 'http://localhost') return r.abort()
  const path = url.pathname
  if (path === '/local/v1/state')
    return r.fulfill({
      json: {
        agents,
        history: { default: history },
        model: { baseURL: 'http://localhost/v1', model: 'Friday' },
      },
    })
  if (path === '/local/v1/history')
    return r.fulfill({
      json: r.request().postDataJSON().op === 'list' ? { items: [history] } : { turns },
    })
  if (path === '/local/v1/being') return r.fulfill({ json: being })
  if (path === '/')
    return r.fulfill({
      contentType: 'text/html',
      body: (await readFile(join(dir, 'index.html'), 'utf8')).replace(
        '<head>',
        '<head><meta name="friday-mode" content="personal">',
      ),
    })
  if (path.startsWith('/assets/') || path === '/registerSW.js')
    return r.fulfill({ path: join(dir, path) })
  return r.abort()
}
async function scenes(page, dir, mode, snap) {
  await page.route('**/*', (r) => route(r, dir))
  await page.routeWebSocket('**/relay', () => {})
  await page.clock.setFixedTime(new Date(now))
  await page.addInitScript(() =>
    localStorage.setItem('friday.chat.identity.v1', 'abandon '.repeat(11) + 'about'),
  )
  await page.goto('http://localhost/')
  await page.addStyleTag({
    content:
      '*{animation:none!important;transition:none!important;caret-color:transparent!important}',
  })
  await page.locator('[data-agent-id=default]').waitFor()
  const click = (label) => page.getByRole('button', { name: label, exact: true }).click()
  await snap('list')
  await page.getByTestId('profile').click()
  await snap('profile')
  await page.keyboard.press('Escape')
  await page.locator('[data-agent-id=default]').click()
  await page.locator('.tool').waitFor()
  await snap('chat')
  await page.locator('.tool summary').click()
  await snap('collapsed')
  await page.locator('.tool summary').click()
  await page.getByTestId('composer').fill('一条草稿，Shift + Enter\n第二行')
  await snap('draft')
  await click('Being 状态')
  await page.locator('.bp-hero').waitFor()
  await snap('psyche')
  await page.locator('.bp-expand summary').click()
  await page.locator('.dialog-body').evaluate((e) => {
    e.scrollTop = e.scrollHeight
  })
  await snap('signals')
  await click('记忆')
  await snap('memory')
  await click('梦境')
  await snap('dream')
  await click('关闭')
  await click('历史对话')
  await page.getByTestId('history-item').waitFor()
  await snap('history')
  await page.getByTestId('history-delete').click()
  await snap('confirm')
  await click('取消')
  await click('关闭')
  await click('Being 设置')
  await snap('settings')
  await page.getByRole('tab', { name: '模型配置' }).click()
  await snap('model')
  await page.getByRole('tab', { name: '模型配置' }).press('ArrowRight')
  await snap('manage')
  await click('连接远程 Being')
  await snap('remote')
  await click('关闭')
  await page.getByTestId('composer').fill('')
  if (mode.width <= 760) await click('返回')
  await page.getByRole('searchbox').fill('小满')
  await snap('search')
  await click('新建聊天')
  await snap('new')
  await page.getByRole('dialog').getByRole('button', { name: '我的邀请链接' }).click()
  await page.getByAltText('邀请二维码').waitFor()
  await snap('invite')
  await click('关闭')
  await click('新建聊天')
  // Both previews need the same generated avatar. The fixture never submits this form.
  await page.evaluate(() => {
    crypto.randomUUID = () => 'f8790285-ff8b-4f41-b24c-ba8c8b27b486'
  })
  await page.getByTestId('new-agent').click()
  await page.getByTestId('agent-name').fill('南星')
  await page.getByTestId('agent-persona').fill('喜欢科幻与天文。')
  await snap('create')
}
async function compare(page, a, b) {
  return page.evaluate(
    async ([a, b]) => {
      async function raster(data) {
        const img = new Image()
        img.src = 'data:image/png;base64,' + data
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.width
        canvas.height = img.height
        const g = canvas.getContext('2d')
        g.drawImage(img, 0, 0)
        return g.getImageData(0, 0, img.width, img.height)
      }
      const first = await raster(a),
        second = await raster(b)
      let count = 0,
        peak = 0
      const diff = first.data
      for (let i = 0; i < diff.length; i += 4) {
        const change = Math.max(...[0, 1, 2].map((k) => Math.abs(diff[i + k] - second.data[i + k])))
        if (change) count++
        peak = Math.max(peak, change)
        diff[i] = change ? 255 : 0
        diff[i + 1] = diff[i + 2] = 0
      }
      const out = document.createElement('canvas')
      out.width = first.width
      out.height = first.height
      out.getContext('2d').putImageData(first, 0, 0)
      return {
        count,
        peak,
        total: first.width * first.height,
        mask: count ? out.toDataURL().split(',')[1] : '',
      }
    },
    [a.toString('base64'), b.toString('base64')],
  )
}
await mkdir(output, { recursive: true })
const browser = await chromium.launch({
  args: ['--disable-partial-raster', '--disable-gpu-rasterization'],
})
let different = 0
try {
  const lab = await browser.newPage()
  for (const [width, height, scale, colorScheme] of [
    [1280, 820, 1, 'light'],
    [390, 844, 2, 'dark'],
    [1440, 900, 1, 'dark'],
    [375, 760, 1, 'light'],
  ]) {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: scale,
      isMobile: width < 760,
      hasTouch: width < 760,
      colorScheme,
      serviceWorkers: 'block',
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
    })
    const reference = new Map()
    for (const [dir, kind] of [
      [original, 'before'],
      [candidate, 'after'],
    ]) {
      const page = await context.newPage()
      page.setDefaultTimeout(10000)
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await scenes(page, dir, { width }, async (label) => {
        const id = width + '-' + label
        await page.mouse.move(1, 1)
        await page.evaluate(async () => {
          await document.fonts.ready
          await Promise.allSettled([...document.images].map((i) => i.decode()))
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
        })
        assert.deepEqual(errors, [])
        const shot = await page.screenshot()
        await writeFile(join(output, id + '-' + kind + '.png'), shot)
        if (kind === 'before') {
          reference.set(id, shot)
          return
        }
        for (const scene of [
          'navigation',
          'sidebar',
          ...([
            'chat',
            'collapsed',
            'draft',
            'psyche',
            'signals',
            'memory',
            'dream',
            'settings',
            'history',
          ].includes(label)
            ? ['conversation', 'tool']
            : []),
          ...(['psyche', 'signals', 'memory', 'dream'].includes(label) ? ['being'] : []),
          ...(['settings', 'model', 'manage', 'create'].includes(label)
            ? ['settings']
            : ['history', 'invite'].includes(label)
              ? [label]
              : []),
        ])
          assert.equal(
            await page.locator('[data-muser="' + scene + '"]').count(),
            1,
            'Missing ' + scene + ' in ' + id,
          )
        const { count, peak, total, mask } = await compare(lab, reference.get(id), shot)
        if (count) await writeFile(join(output, id + '-diff.png'), Buffer.from(mask, 'base64'))
        different += count
        console.log(id, count, '/', total, 'peak', peak)
      })
      await page.close()
    }
    await context.close()
  }
  assert.equal(different, 0, 'Changed pixels')
} finally {
  await browser.close()
}
