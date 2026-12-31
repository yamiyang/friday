// Browser checks drive real pointer and keyboard events. Only test pages record painted labels.
import assert from 'node:assert/strict'
export async function canvasPage(page) {
  await page.addInitScript(() => {
    const prototype = CanvasRenderingContext2D.prototype
    const reset = prototype.setTransform,
      write = prototype.fillText
    const lines = []
    prototype.setTransform = function (...args) {
      if (this.canvas.dataset.muser) lines.length = 0
      return reset.apply(this, args)
    }
    prototype.fillText = function (value, ...args) {
      if (this.canvas.dataset.muser)
        lines.push({ value, x: this.getTransform().e + args[0] * devicePixelRatio })
      return write.call(this, value, ...args)
    }
    window.findRegion = ({ id, type, role, agent, cls, label, text, main, hidden }) => {
      const surface = document.querySelector('canvas[data-muser]')
      if (!surface?.regions) return false
      const boxes = surface.regions()
      const modal = boxes.some((r) => r.modal)
      const found = text
        ? lines
            .filter((r) => !main || innerWidth <= 760 || r.x > 300 * devicePixelRatio)
            .map((r) => r.value)
            .join('')
            .includes(text)
        : boxes.find(
            (r) =>
              (!modal || r.modal) &&
              (!type || r.type === type) &&
              (!id || r.id === id) &&
              (!cls || r.cls.split(' ').includes(cls)) &&
              (!agent || r.agent === agent) &&
              (!label || r.label === label) &&
              (!role || r.role === role),
          )
      return hidden ? !found : found || false
    }
  })
  const idle = () =>
    page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    )
  const region = (query) => {
    async function waitFor({ state } = {}) {
      try {
        const handle = await page.waitForFunction((q) => window.findRegion(q), {
          ...query,
          hidden: state === 'hidden',
        })
        const data = await handle.jsonValue()
        await handle.dispose()
        return data
      } catch (error) {
        throw new Error(
          'Canvas region missing ' +
            JSON.stringify({ ...query, text: query.text ? '[text]' : undefined }),
          { cause: error },
        )
      }
    }
    async function click() {
      const b = await waitFor()
      assert(!b.disabled, 'Disabled Canvas control')
      await page.mouse.click(b.x + b.w / 2, b.y + b.h / 2)
      await idle()
    }
    return {
      waitFor,
      click,
      first() {
        return this
      },
      filter({ hasText }) {
        return region({ ...query, text: hasText })
      },
      getByText(text) {
        return region({ ...query, text })
      },
      getByRole(role, { name }) {
        return region({ type: role, label: name })
      },
      count: () => page.evaluate((q) => Number(!!window.findRegion(q)), query),
      async inputValue() {
        await click()
        return page.locator('textarea').inputValue()
      },
      async fill(value) {
        await click()
        await page.keyboard.press('ControlOrMeta+a')
        if (value) await page.keyboard.insertText(value)
        else await page.keyboard.press('Backspace')
        await idle()
      },
      async press(key) {
        await page.keyboard.press(key)
        await idle()
      },
      async evaluate() {
        const b = await waitFor()
        await page.mouse.move(b.x + b.w / 2, b.y + b.h / 2)
        await page.mouse.wheel(0, 2000)
        await idle()
      },
    }
  }
  const ui = {
    getByTestId: (id) => region({ id }),
    getByText: (text) => region({ text }),
    getByAltText: (label) => region({ label }),
    getByRole: (role, { name } = {}) =>
      region(
        role === 'main'
          ? { main: true }
          : role === 'searchbox'
            ? { type: 'input' }
            : role === 'button'
              ? { type: 'button', label: name }
              : { role, label: name },
      ),
    locator(selector) {
      if (selector.includes('data-agent-id'))
        return region({ agent: selector.split('=')[1].replace(/["\]]/g, '') })
      if (selector.includes('新建聊天')) return region({ label: '新建聊天' })
      if (selector.endsWith(' summary')) return region({ type: 'summary' })
      return region({ cls: selector.split('.').pop() })
    },
  }
  return new Proxy(page, {
    get(target, key) {
      if (Object.hasOwn(ui, key)) return ui[key]
      const v = Reflect.get(target, key)
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}

export async function verifySurface(page) {
  const result = await page.evaluate(() => {
    const host = document.getElementById('root')
    const canvas = host.querySelector('canvas')
    return {
      visible: Array.from(host.querySelectorAll('*'))
        .filter((e) => getComputedStyle(e).opacity !== '0')
        .map((e) => e.tagName),
      controls: canvas.regions().length,
      text: host.textContent,
    }
  })
  assert.deepEqual(result.visible, ['CANVAS'])
  assert.equal(result.text, '')
  assert.ok(result.controls > 0)
}
