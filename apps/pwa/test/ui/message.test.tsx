import { Column } from '@kinyo/ui'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { Markdown } from '../../src/components/Markdown'
import { MessageItem, type MessageItemProps } from '../../src/conversation/MessageItem'
import { clock } from '../../src/lib/format'
import { appColors } from '../../src/theme'
import type { OptionsReplyHandler } from '../../src/lib/options'
import { Disclosure, CopyButton } from '../../src/components/ui'
import {
  absent,
  all,
  announced,
  canvasOf,
  click,
  close,
  count,
  exposed,
  fill,
  focus,
  gone,
  mount,
  one,
  press,
  see,
  shown,
  type,
} from './canvas'
import { deferred, live } from './fixture'

const config = { question: '选择方案', choices: ['方案一', '方案二'] }
const fence = (value: object = config) => '```options\n' + JSON.stringify(value) + '\n```'
type Props = { text: string; onOptionsReply?: OptionsReplyHandler }
const markdown = (props: Props) => live<Props>(props, (p) => <Markdown {...p} />)
const choice = (name: string) => one('checkbox', name)
const pick = async (name: string) => (await choice(name)).click()
const checked = async (name: string, value = true) => {
  const target = expect.element(await choice(name))
  await (value ? target.toBeChecked() : target.not.toBeChecked())
}
const enabled = async (role: 'button' | 'checkbox', name: string, value = true) => {
  const target = expect.element(await one(role, name))
  await (value ? target.toBeEnabled() : target.toBeDisabled())
}
const top = (el: Element) => el.getBoundingClientRect().top

afterEach(() => {
  close()
  vi.restoreAllMocks()
})

describe('messages', () => {
  it.each([false, true])('paints a visible bubble background (mine=%s)', async (mine) => {
    live<MessageItemProps>(
      { message: { id: '1', createdAt: 1800000000, text: '正文' }, mine },
      (p) => <MessageItem {...p} />,
    )
    await see('正文')
    const canvas = canvasOf('stage')
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
    const hex = mine ? appColors.light.mine : appColors.light.bubbleOther
    const rgb = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16))
    let found = false
    for (let i = 0; i < data.length; i += 4)
      if (data[i] === rgb[0] && data[i + 1] === rgb[1] && data[i + 2] === rgb[2]) {
        found = true
        break
      }
    expect(found).toBe(true)
  })
  const message = { id: '1', createdAt: 1800000000, text: '正文' }

  it.each([false, true])(
    'puts the time above the bubble with its actions (mine=%s)',
    async (mine) => {
      const onReply = vi.fn()
      const onCopy = vi.fn()
      live<MessageItemProps>({ message, mine, onReply, onCopy }, (p) => <MessageItem {...p} />)
      const time = page.getByText(clock(message.createdAt), { exact: true })
      const body = page.getByText('正文', { exact: true })
      await see('正文')
      expect(time.elements()).toHaveLength(1)
      expect(top(time.element())).toBeLessThan(top(body.element()))
      // Actions sit on the inner side of the bubble.
      const action = (await one('button', '回复')).element().getBoundingClientRect()
      const text = body.element().getBoundingClientRect()
      expect(action.left < text.left).toBe(mine)
      await click('回复')
      await click('复制')
      expect(onReply).toHaveBeenCalledOnce()
      expect(onCopy).toHaveBeenCalledOnce()
    },
  )

  it('marks a pending reply and quotes the earlier message once it is known', async () => {
    const reply = { ...message, text: 'Reply', replyTo: 'one' }
    const ui = live<MessageItemProps>({ message: reply, mine: false, pending: true }, (p) => (
      <MessageItem {...p} />
    ))
    await see(clock(message.createdAt) + ' · 等待发送')
    await see('回复了一条较早的消息')
    ui.set({ pending: false, replied: { name: 'Bob', text: '**Intro**\n' + 'x'.repeat(70) } })
    await see(clock(message.createdAt))
    await see('Bob Intro ' + 'x'.repeat(53) + '…')
    await see('Reply')
  })
})

describe('sharpness', () => {
  it.each([1180, 1181, 1187])('copies every bitmap to whole pixels at width %i', async (width) => {
    const blurred: string[] = []
    for (const type of [CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D]) {
      const draw = type.prototype.drawImage as (...args: unknown[]) => void
      vi.spyOn(type.prototype, 'drawImage').mockImplementation(function (
        this: CanvasRenderingContext2D,
        ...args: unknown[]
      ) {
        const box = (args.length === 9 ? args.slice(5) : args.slice(1)) as number[]
        if (box.some((value) => Math.abs(value - Math.round(value)) > 0.01))
          blurred.push(box.join())
        draw.apply(this, args)
      })
    }
    await page.viewport(width, 900)
    const parts = [0, 1, 2]
    const item = { message: { id: '1', createdAt: 1800000000, text: '正文' }, onCopy: vi.fn() }
    mount(
      <Column>
        <MessageItem {...item} mine />
        {parts.map((_, i) => (
          <MessageItem {...item} mine={false} first={!i} last={i === parts.length - 1}>
            <Disclosure title="sandbox.exec" status="已完成">
              <CopyButton value="exit=0" />
            </Disclosure>
          </MessageItem>
        ))}
      </Column>,
    )
    await click('展开sandbox.exec，已完成')
    await click('展开sandbox.exec，已完成')
    await click('展开sandbox.exec，已完成')
    await count('button', '收起sandbox.exec，已完成', 3)
    await count('button', '复制', 5)
    expect(CanvasRenderingContext2D.prototype.drawImage).toHaveBeenCalled()
    expect(blurred).toEqual([])
    // The left edge of the bubble runs through both rows without a notch.
    const [from, to] = all('button', '收起sandbox.exec，已完成').map((el) => Math.round(top(el)))
    const { data } = canvasOf('stage')
      .getContext('2d')!
      .getImageData(1, from!, 1, to! - from!)
    expect(new Set(new Uint32Array(data.buffer)).size).toBe(1)
    await page.viewport(1180, 1400)
  })
})

describe('rich text', () => {
  it('paints inline styles, lists, quotes, tables and code as readable text', async () => {
    markdown({
      text: [
        '# 标题 **粗**',
        '## 小节',
        '### 细节',
        '**粗** *斜* ~~删~~ `码` 很长的一段文字'.repeat(12),
        '- one\n  continued\n- two',
        '> quoted',
        '---',
        '| A | B |\n|---|---|\n| C | *D* |',
        '```ts\na()\nb()\n```',
        '<script>alert(1)</script>',
      ].join('\n\n'),
    })
    for (const name of ['标题 粗', '小节', '细节']) await shown('heading', name)
    await see(/^粗 斜 删 码 很长的一段文字粗 斜/)
    for (const value of ['one continued', 'two', 'quoted', 'A', 'B', 'C', 'D', 'a() b()'])
      await see(value)
    await see('<script>alert(1)</script>')
    expect(document.querySelector('#stage script')).toBeNull()
  })

  it('names each destination and never loads a remote image', async () => {
    const pixel = 'https://images.example/tracker'
    markdown({
      text: `[source](https://example.org) [x](javascript:alert(1)) [mail](mailto:a@b.test)\n\n![](${pixel})`,
    })
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await (await one('link', '↗ source · example.org')).click()
    expect(open).toHaveBeenCalledExactlyOnceWith(
      'https://example.org/',
      '_blank',
      'noopener,noreferrer',
    )
    await shown('link', '↗ mail · a@b.test')
    await shown('link', '↗ images.example')
    await count('link', undefined, 6)
    await see('source x mail')
    expect(document.querySelector('img')).toBeNull()
    const loaded = performance.getEntriesByType('resource').map((entry) => entry.name)
    expect(loaded).not.toContain(pixel)
  })
})

describe('options', () => {
  it('needs a reply callback and a closed fence before it shows a form', async () => {
    const onOptionsReply = vi.fn(async () => true)
    const ui = markdown({ text: `前文 **强调**\n\n${fence()}\n\n后文` })
    await see(JSON.stringify(config))
    await absent('checkbox')
    ui.set({ onOptionsReply })
    await see('选择方案')
    await count('checkbox', undefined, 3)
    await gone(JSON.stringify(config))
    await see('前文 强调')
    await see('后文')
    ui.set({ text: fence().slice(0, -4) })
    await absent('checkbox')
    await see(JSON.stringify(config))
    expect(onOptionsReply).not.toHaveBeenCalled()
  })

  it('shows hostile option text literally', async () => {
    const question = '<img src=x onerror=alert(1)> [link](https://tracker.test)'
    const choices = ['<script>bad()</script>', 'https://tracker.test']
    markdown({ text: fence({ question, choices }), onOptionsReply: vi.fn() })
    await see(question)
    for (const name of choices) await shown('checkbox', name)
    await absent('link')
    expect(document.querySelector('#stage img, #stage script')).toBeNull()
  })

  it('sends one choice only after the submit button', async () => {
    const onOptionsReply = vi.fn(async () => true)
    markdown({ text: fence(), onOptionsReply })
    await enabled('button', '提交', false)
    await pick('方案一')
    await checked('方案一')
    await pick('方案二')
    await checked('方案二')
    await checked('方案一', false)
    expect(onOptionsReply).not.toHaveBeenCalled()
    await click('提交')
    await see('已回复')
    expect(announced()).toBe('已回复')
    expect(onOptionsReply).toHaveBeenCalledExactlyOnceWith('选择方案\n方案二')
    await enabled('button', '提交', false)
    await enabled('checkbox', '方案一', false)
  })

  it('keeps the order of several choices and adds a bounded custom answer', async () => {
    const onOptionsReply = vi.fn(async () => true)
    markdown({ text: fence({ ...config, multiple: true }), onOptionsReply })
    await see('可多选')
    for (const name of ['方案二', '方案一', '其他']) await pick(name)
    await enabled('button', '提交', false)
    expect((await focus('其他内容')).maxLength).toBe(1000)
    await type('   ')
    await enabled('button', '提交', false)
    await type('  自定义\n回答  ')
    await press('{Enter}')
    expect(onOptionsReply).not.toHaveBeenCalled()
    await type('  自定义\n回答  ')
    await click('提交')
    await see('已回复')
    expect(onOptionsReply).toHaveBeenCalledExactlyOnceWith(
      '选择方案\n方案一\n方案二\n其他：自定义\n回答',
    )
  })

  it('removes a deselected choice', async () => {
    const onOptionsReply = vi.fn(async () => true)
    markdown({ text: fence({ ...config, multiple: true }), onOptionsReply })
    for (const name of ['方案一', '方案二', '方案一']) await pick(name)
    await checked('方案一', false)
    await click('提交')
    await see('已回复')
    expect(onOptionsReply).toHaveBeenCalledExactlyOnceWith('选择方案\n方案二')
  })

  it.each(['rejected', 'refused', 'unclear'])('keeps the answer after a %s reply', async (kind) => {
    const first = deferred<boolean>()
    const onOptionsReply = vi
      .fn<OptionsReplyHandler>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(true)
    markdown({ text: fence(), onOptionsReply })
    await pick('其他')
    await fill('其他内容', 'keep me')
    const submit = await one('button', '提交')
    // Two activations before the next frame must send one reply.
    const button = submit.element() as HTMLButtonElement
    button.click()
    button.click()
    expect(onOptionsReply).toHaveBeenCalledOnce()
    await enabled('button', '提交中…', false)
    await enabled('checkbox', '方案一', false)
    if (kind === 'rejected') first.reject(new Error('private failure details'))
    else first.resolve(kind === 'refused' ? false : (undefined as unknown as boolean))
    await see('回复未发送，请重试。')
    expect(exposed()).not.toContain('private failure details')
    await checked('其他')
    expect((await focus('其他内容')).value).toBe('keep me')
    await click('提交')
    await see('已回复')
    await gone('回复未发送，请重试。')
    expect(onOptionsReply).toHaveBeenLastCalledWith('选择方案\n其他：keep me')
  })

  it('keeps its state while the parent renders again and separates two forms', async () => {
    const reply = deferred<boolean>()
    const onOptionsReply = vi.fn((_text: string) => reply.promise)
    const text = `${fence()}\n\n${fence({ question: '另一个问题', choices: ['a', 'b'] })}`
    const again = () => ui.set({ onOptionsReply: (value: string) => onOptionsReply(value) })
    const ui = markdown({ text, onOptionsReply })
    await pick('方案一')
    again()
    await checked('方案一')
    await expect.poll(() => all('button', '提交').length).toBe(2)
    await expect.element(await one('button', '提交', 1)).toBeDisabled()
    await click('提交')
    again()
    await enabled('checkbox', '方案一', false)
    await enabled('checkbox', 'a')
    reply.resolve(true)
    await see('已回复')
    again()
    await see('已回复')
    expect(onOptionsReply).toHaveBeenCalledExactlyOnceWith('选择方案\n方案一')
  })

  it('answers from the keyboard', async () => {
    const onOptionsReply = vi.fn(async () => true)
    markdown({ text: fence(), onOptionsReply })
    await pick('方案一')
    await press('{Tab}')
    await press(' ')
    await checked('方案二')
    await enabled('button', '提交')
    await press('{Tab}{Tab}{Enter}')
    await see('已回复')
    expect(onOptionsReply).toHaveBeenCalledExactlyOnceWith('选择方案\n方案二')
  })

  it('stays plain in an ordinary message', async () => {
    live<MessageItemProps>(
      { message: { id: '1', createdAt: 1, text: fence() }, mine: true },
      (p) => <MessageItem {...p} />,
    )
    await see(JSON.stringify(config))
    await absent('checkbox')
  })
})
