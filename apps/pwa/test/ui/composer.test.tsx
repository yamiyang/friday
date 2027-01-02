import { createIdentity } from '@friday/core'
import { afterEach, expect, it, vi } from 'vitest'
import { Composer, type ComposerProps } from '../../src/conversation/Composer'
import { LocalDraft } from '../../src/lib/drafts'
import {
  absent,
  announced,
  canvasOf,
  click,
  close,
  editor,
  exposed,
  focus,
  gone,
  holds,
  one,
  press,
  see,
  shown,
  type,
} from './canvas'
import { deferred, live } from './fixture'

function memoryStorage() {
  const records = new Map<string, string>()
  return {
    get length() {
      return records.size
    },
    key: (index: number) => Array.from(records.keys())[index] ?? null,
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => {
      records.set(key, value)
    },
    removeItem: (key: string) => {
      records.delete(key)
    },
  }
}
const view = (props: ComposerProps & { instance?: number }) => (
  <Composer key={props.draft.key + (props.instance ?? '')} {...props} />
)
const box = () => focus('消息')
const change = async (value: string) => {
  await box()
  await type(value)
}
const enter = () => press('{Enter}')

afterEach(() => {
  close()
  vi.restoreAllMocks()
})
async function setup() {
  const identity = createIdentity().identity
  const storage = memoryStorage()
  const onSend = vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true)
  const onCancelReply = vi.fn()
  const draft = new LocalDraft(storage, identity, 'alice')
  const props = { draft, onSend, onCancelReply }
  const ui = live<ComposerProps & { instance?: number }>(props, view)
  await shown('textbox', '消息')
  const to = (id: string, owner = identity) => ui.set({ draft: new LocalDraft(storage, owner, id) })
  return { ui, props, storage, identity, onSend, onCancelReply, draft, to }
}

it('encrypts every edit, restores it after a remount and isolates chats and accounts', async () => {
  const { ui, storage, draft, to } = await setup()
  await change('  私密草稿\n第二行  ')
  expect(storage.length).toBe(1)
  const raw = storage.getItem(storage.key(0)!)!
  expect(raw).not.toContain('私密草稿')
  expect(raw).not.toContain(draft.identity.nsec)
  to('bob')
  await holds('消息', '')
  await change('Bob 草稿')
  to('alice')
  await holds('消息', '  私密草稿\n第二行  ')
  to('alice', createIdentity().identity)
  await holds('消息', '')
  ui.set({ draft, instance: 2 })
  await holds('消息', '  私密草稿\n第二行  ')
})

it('keeps failed sends and newer edits, and clears only the text that was sent', async () => {
  const { onSend, storage } = await setup()
  await change('failed')
  onSend.mockResolvedValueOnce(false)
  await enter()
  await holds('消息', 'failed')
  onSend.mockRejectedValueOnce(new Error('failure'))
  await enter()
  await vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(2))
  await holds('消息', 'failed')
  const send = deferred<boolean>()
  onSend.mockReturnValueOnce(send.promise)
  await enter()
  await type('new during send')
  send.resolve(true)
  await send.promise
  await holds('消息', 'new during send')
  await enter()
  await holds('消息', '')
  expect(storage.length).toBe(0)
})

it('does not let a send in one chat clear text entered in another', async () => {
  const { onSend, to } = await setup()
  const send = deferred<boolean>()
  onSend.mockReturnValueOnce(send.promise)
  await change('Alice sending')
  await enter()
  to('bob')
  await holds('消息', '')
  await change('Bob unsent')
  send.resolve(true)
  await send.promise
  await holds('消息', 'Bob unsent')
  to('alice')
  await holds('消息', '')
})

it('keeps a draft that was edited and restored while an older send was pending', async () => {
  const { onSend } = await setup()
  const send = deferred<boolean>()
  onSend.mockReturnValueOnce(send.promise)
  await change('same')
  await enter()
  await type('edited')
  await type('same')
  send.resolve(true)
  await send.promise
  await holds('消息', 'same')
})

it('settles a send from an earlier mount without losing newer text', async () => {
  const { ui, onSend } = await setup()
  const first = deferred<boolean>()
  onSend.mockReturnValueOnce(first.promise)
  await change('old pending')
  await enter()
  ui.set({ instance: 1 })
  await holds('消息', 'old pending')
  await change('new after reload')
  first.resolve(true)
  await first.promise
  ui.set({ instance: 2 })
  await holds('消息', 'new after reload')
  const second = deferred<boolean>()
  onSend.mockReturnValueOnce(second.promise)
  await enter()
  ui.set({ instance: 3 })
  await holds('消息', 'new after reload')
  second.resolve(true)
  await holds('消息', '')
})

it('neither erases nor reveals a corrupted draft', async () => {
  const { ui, storage } = await setup()
  await change('private')
  const key = storage.key(0)!
  storage.setItem(key, '{corrupt')
  ui.set({ instance: 1 })
  await see(/本地草稿保存或读取失败/)
  expect(announced()).toContain('本地草稿保存或读取失败')
  await holds('消息', '')
  expect(storage.getItem(key)).toBe('{corrupt')
})

it('warns when storage is blocked, never stores plaintext and keeps the input', async () => {
  const { storage, onSend } = await setup()
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('quota')
  })
  await change('不能落盘的草稿')
  await see(/本地草稿保存或读取失败/)
  expect(storage.length).toBe(0)
  await enter()
  await vi.waitFor(() => expect(onSend).toHaveBeenCalledOnce())
  await holds('消息', '不能落盘的草稿')
})

it('keeps text that could not be stored when an older send succeeds', async () => {
  const { storage, onSend } = await setup()
  const send = deferred<boolean>()
  onSend.mockReturnValueOnce(send.promise)
  await change('sent')
  await enter()
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('quota')
  })
  await type('only on screen')
  send.resolve(true)
  await send.promise
  expect(storage.length).toBe(0)
  await holds('消息', 'only on screen')
})

it('stores input during IME composition and never sends while composing', async () => {
  const { onSend, storage } = await setup()
  const input = await box()
  const compose = (type: string) =>
    input.dispatchEvent(new CompositionEvent(type, { bubbles: true, data: '中文' }))
  const key = (init: KeyboardEventInit) =>
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
    )
  compose('compositionstart')
  await type('中文\n草稿')
  expect(storage.length).toBe(1)
  key({})
  compose('compositionend')
  key({ keyCode: 229 })
  key({ isComposing: true })
  key({ shiftKey: true })
  expect(onSend).not.toHaveBeenCalled()
  await enter()
  await vi.waitFor(() => expect(onSend).toHaveBeenCalledWith('中文\n草稿'))
})

it('limits text, shows the quoted message and prevents duplicate sends', async () => {
  const { ui, onSend, onCancelReply } = await setup()
  ui.set({ reply: { name: 'Alice', text: 'previous message' } })
  await see('回复 Alice：previous message')
  await click('取消回复')
  expect(onCancelReply).toHaveBeenCalledOnce()
  ui.set({ reply: undefined })
  await gone('回复 Alice：previous message')
  expect((await box()).maxLength).toBe(12000)
  ui.set({ maxLength: 4096 })
  await expect.poll(() => editor().maxLength).toBe(4096)
  await change('   ')
  await enter()
  expect(onSend).not.toHaveBeenCalled()
  const send = deferred<boolean>()
  onSend.mockReturnValueOnce(send.promise)
  await change('  a message  ')
  await enter()
  await enter()
  expect(onSend).toHaveBeenCalledExactlyOnceWith('a message')
  send.resolve(true)
  await send.promise
  await holds('消息', '')
})

it('lets the entire composer accept input and sends only on Enter', async () => {
  const { onSend } = await setup()
  const field = await one('textbox', '消息')
  const { right, width, top } = field.element().getBoundingClientRect()
  const canvas = canvasOf('stage')
  const bounds = canvas.getBoundingClientRect()
  const ratio = canvas.width / bounds.width
  const rgba = (x: number) => [
    ...canvas
      .getContext('2d')!
      .getImageData(Math.round(x * ratio), Math.round((top - bounds.top + 64) * ratio), 1, 1).data,
  ]
  expect(right).toBeCloseTo(bounds.right, 0)
  expect(rgba(width / 2)).toEqual([0, 0, 0, 0])
  await absent('button', '发送')
  await field.click({ position: { x: width - 6, y: 24 } })
  await expect.poll(() => editor().getAttribute('aria-label')).toBe('消息')
  await press('first{Shift>}{Enter}{/Shift}second')
  await holds('消息', 'first\nsecond')
  expect(rgba(width - 1)).toEqual([0, 0, 0, 0])
  expect(onSend).not.toHaveBeenCalled()
  await enter()
  await holds('消息', '')
  expect(onSend).toHaveBeenCalledExactlyOnceWith('first\nsecond')
})

it('keeps the next draft until sending is allowed', async () => {
  const { ui, onSend, draft } = await setup()
  ui.set({ sendDisabled: true })
  await change('next')
  await enter()
  expect(onSend).not.toHaveBeenCalled()
  expect(draft.read().text).toBe('next')
  ui.set({ sendDisabled: false })
  await enter()
  await holds('消息', '')
  expect(onSend).toHaveBeenCalledExactlyOnceWith('next')
})

it('removes empty drafts and keeps the text when sent ciphertext cannot be removed', async () => {
  const { storage, draft } = await setup()
  await change('typing')
  await type('')
  expect(storage.length).toBe(0)
  await type('please keep')
  vi.spyOn(storage, 'removeItem').mockImplementationOnce(() => {
    throw Error('storage denied')
  })
  await enter()
  await see(/本地草稿/)
  await holds('消息', 'please keep')
  expect(draft.read().text).toBe('please keep')
  expect(exposed()).not.toContain('storage denied')
})

it('draws placeholder text at a readable 14px size', async () => {
  await setup()
  const field = (await one('textbox', '消息')).element().getBoundingClientRect()
  const canvas = canvasOf('stage')
  const ratio = canvas.width / canvas.clientWidth
  const x = Math.round(field.left * ratio)
  const y = Math.round(field.top * ratio)
  const width = Math.round(Math.min(field.width, 320) * ratio)
  const height = Math.round(32 * ratio)
  const { data } = canvas.getContext('2d')!.getImageData(x, y, width, height)
  let minY = Infinity
  let maxY = -Infinity
  let count = 0
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const alpha = data[(row * width + col) * 4 + 3]!
      if (alpha > 40) {
        count++
        minY = Math.min(minY, row)
        maxY = Math.max(maxY, row)
      }
    }
  expect(count).toBeGreaterThan(50)
  const glyphHeight = (maxY - minY + 1) / ratio
  expect(glyphHeight).toBeGreaterThanOrEqual(10)
  expect(glyphHeight).toBeLessThanOrEqual(15)
})
