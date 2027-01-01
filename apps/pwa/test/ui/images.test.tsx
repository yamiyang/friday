import { createIdentity } from '@friday/core'
import { ImagePartSchema, type ImagePart } from '@friday/schema'
import { afterEach, expect, it, vi } from 'vitest'
import { Composer, type ComposerProps } from '../../src/conversation/Composer'
import { MessageImage } from '../../src/conversation/MessageImage'
import { LocalDraft } from '../../src/lib/drafts'
import {
  claimImages,
  encryptImage,
  fetchImage,
  MAX_RAW_IMAGE_BYTES,
  MAX_UPLOAD_BYTES,
  prepareImage,
  uploadImage,
} from '../../src/lib/images'
import { click, close, editor, fill, gone, one, press, see, shown } from './canvas'
import { app, deferred, fakeDirect, leave, live, openRow, publish } from './fixture'

const id = '11111111-1111-4111-8111-111111111111'
const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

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
async function imageBytes(type = 'image/png', width = 4, height = 4) {
  return new Uint8Array(await (await imageFile(type, width, height)).arrayBuffer())
}
async function imageFile(type = 'image/png', width = 4, height = 4, name = 'pic.png') {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.fillStyle = '#f00'
  context.fillRect(0, 0, width, height)
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), type))
  return new File([blob], name, { type })
}
function transfer(files: File[]) {
  const data = new DataTransfer()
  for (const file of files) data.items.add(file)
  return data
}
function dispatch(type: string, dataTransfer: DataTransfer | undefined, field: 'clipboardData' | 'dataTransfer' = 'dataTransfer') {
  const event = new Event(type, { bubbles: true, cancelable: true })
  if (dataTransfer) Object.defineProperty(event, field, { value: dataTransfer })
  window.dispatchEvent(event)
  return event
}
async function encryptedPart(bytes = pngBytes, width = 4, height = 4, mime: ImagePart['mime'] = 'image/png') {
  const encrypted = await encryptImage(bytes, mime, width, height)
  return {
    encrypted,
    part: ImagePartSchema.parse({
      type: 'x-image',
      id,
      key: encrypted.key,
      iv: encrypted.iv,
      mime,
      width,
      height,
    }),
  }
}

afterEach(() => {
  leave()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

it('compresses, encrypts, uploads and decrypts an image without browser storage', async () => {
  let uploaded: Uint8Array | undefined
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (input === '/local/v1/images') {
      uploaded = new Uint8Array(await new Response(init!.body).arrayBuffer())
      const headers = new Headers(init!.headers)
      expect(headers.get('content-type')).toBe('image/jpeg')
      expect(headers.get('x-image-magic')).toBe('ffd8ff')
      expect(headers.get('authorization')).toMatch(/^Bearer [0-9a-f-]{36}$/)
      return Response.json({ id, mime: 'image/jpeg', width: 4, height: 4, size: uploaded.length })
    }
    if (input === '/local/v1/images/' + id) return new Response(uploaded as BodyInit)
    return new Response('no', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  const file = await imageFile()
  const part = await uploadImage(file)
  expect(part).toMatchObject({ type: 'x-image', id, mime: 'image/jpeg', width: 4, height: 4 })
  expect(part.key).toHaveLength(43)
  expect(part.iv).toHaveLength(16)
  expect(uploaded!.length).toBeGreaterThan(16)
  const bitmap = await fetchImage(part)
  expect([bitmap.width, bitmap.height]).toEqual([4, 4])
  bitmap.close()
  expect(fetchMock).toHaveBeenCalledTimes(2)
  await claimImages([id])
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => { throw new Error('offline') }))
  await claimImages([id])
})

it('rejects bad uploads, bad responses and invalid encrypted images', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response('no', { status: 500 })))
  await expect(uploadImage(await imageFile())).rejects.toThrow('IMAGE_UPLOAD_FAILED')
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ id: 'bad' })))
  await expect(uploadImage(await imageFile())).rejects.toThrow('IMAGE_UPLOAD_FAILED')
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response('not-json')))
  await expect(uploadImage(await imageFile())).rejects.toThrow('IMAGE_UPLOAD_FAILED')
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response('no', { status: 404 })))
  const { part } = await encryptedPart()
  await expect(fetchImage(part)).rejects.toThrow('IMAGE_UNAVAILABLE')
  const png = await imageBytes()
  const valid = await encryptedPart(png, 4, 4)
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(valid.encrypted.ciphertext as BodyInit)))
  await expect(fetchImage({ ...valid.part, mime: 'image/jpeg' })).rejects.toThrow('INVALID_IMAGE')
  const bad = await encryptedPart(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(bad.encrypted.ciphertext as BodyInit)))
  await expect(fetchImage(bad.part)).rejects.toThrow('INVALID_IMAGE')
  const mismatch = await encryptedPart(png, 4, 4)
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(mismatch.encrypted.ciphertext as BodyInit)))
  await expect(fetchImage({ ...mismatch.part, width: 5 })).rejects.toThrow('INVALID_IMAGE')
})

it('validates raw files before compression and handles canvas failures', async () => {
  await expect(prepareImage(new File(['x'], 'a.txt', { type: 'text/plain' }))).rejects.toThrow('INVALID_IMAGE')
  await expect(
    prepareImage({ type: 'image/png', size: MAX_RAW_IMAGE_BYTES + 1 } as Blob),
  ).rejects.toThrow('INVALID_IMAGE')
  await expect(prepareImage(new File(['bad'], 'bad.png', { type: 'image/png' }))).rejects.toThrow('INVALID_IMAGE')
  const file = await imageFile()
  await expect(prepareImage(file, AbortSignal.abort())).rejects.toThrow()
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValueOnce(null)
  await expect(prepareImage(file)).rejects.toThrow('INVALID_IMAGE')
  context.mockRestore()
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementationOnce((callback) => callback!(null))
  await expect(prepareImage(file)).rejects.toThrow('INVALID_IMAGE')
  toBlob.mockRestore()
  const huge = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementationOnce((callback) =>
    callback!({ size: MAX_UPLOAD_BYTES + 1 } as Blob),
  )
  await expect(prepareImage(file)).rejects.toThrow('IMAGE_TOO_LARGE')
  huge.mockRestore()
  const large = await imageFile('image/png', 3000, 4, 'wide.png')
  const prepared = await prepareImage(large)
  expect(prepared.width).toBe(2048)
  expect(prepared.height).toBe(3)
})

it('renders decrypted images, shows the fallback and releases late bitmaps', async () => {
  const { encrypted, part } = await encryptedPart(await imageBytes())
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(encrypted.ciphertext as BodyInit)))
  live({ part }, (props) => <MessageImage part={props.part} />)
  await shown('img', '图片')
  close()
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response('no', { status: 404 })))
  live({ part }, (props) => <MessageImage part={props.part} />)
  await see('[图片]')
  close()
  const realBitmap = await createImageBitmap(await imageFile())
  const decode = deferred<ImageBitmap>()
  vi.stubGlobal('createImageBitmap', vi.fn(() => decode.promise))
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(encrypted.ciphertext as BodyInit)))
  const closeBitmap = vi.spyOn(ImageBitmap.prototype, 'close')
  live({ part }, (props) => <MessageImage part={props.part} />)
  await see('图片加载中…')
  await vi.waitFor(() => expect(createImageBitmap).toHaveBeenCalled())
  close()
  decode.resolve(realBitmap)
  await vi.waitFor(() => expect(closeBitmap).toHaveBeenCalled())
  closeBitmap.mockRestore()
  const failing = deferred<Response>()
  const failingFetch = vi.fn<typeof fetch>(() => failing.promise)
  vi.stubGlobal('fetch', failingFetch)
  live({ part }, (props) => <MessageImage part={props.part} />)
  await see('图片加载中…')
  await vi.waitFor(() => expect(failingFetch).toHaveBeenCalled())
  close()
  failing.reject(new Error('offline'))
  await new Promise((resolve) => setTimeout(resolve, 20))
})

function composerSetup() {
  const identity = createIdentity().identity
  const storage = memoryStorage()
  const onSend = vi.fn<(text: string, parts?: ImagePart[]) => Promise<boolean>>().mockResolvedValue(true)
  const draft = new LocalDraft(storage, identity, 'alice')
  const props: ComposerProps = { draft, onSend, onCancelReply: vi.fn() }
  const ui = live<ComposerProps>(props, (value) => <Composer {...value} />)
  return { ui, onSend, draft }
}

it('accepts pasted, dropped and picked images with thumbnails, removal and sending', async () => {
  const { onSend } = composerSetup()
  await shown('textbox', '消息')
  let release!: (response: Response) => void
  const gate = new Promise<Response>((resolve) => {
    release = resolve
  })
  let calls = 0
  const fetchMock = vi.fn<typeof fetch>(async () => {
    calls++
    if (calls === 1) return gate
    return Response.json({ id })
  })
  vi.stubGlobal('fetch', fetchMock)
  const first = await imageFile()
  const second = await imageFile()
  const pasted = dispatch('paste', transfer([first]), 'clipboardData')
  expect(pasted.defaultPrevented).toBe(true)
  await see('上传中…')
  release(Response.json({ id }))
  await see('已就绪')
  expect(fetchMock).toHaveBeenCalledTimes(1)
  // A second image goes through drop, and the uploader rejects the stale one.
  const dropped = dispatch('drop', transfer([second]))
  expect(dropped.defaultPrevented).toBe(true)
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  await see('已就绪')
  await fill('消息', '')
  await press('{Enter}')
  await vi.waitFor(() =>
    expect(onSend).toHaveBeenCalledWith('[图片]', [
      expect.objectContaining({ type: 'x-image', id }),
      expect.objectContaining({ type: 'x-image', id }),
    ]),
  )
  await gone('已就绪')
  // Removal works before sending.
  dispatch('drop', transfer([second]))
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
  await see('已就绪')
  await click('移除图片', 0)
  await gone('已就绪')
  // Drag over only prevents the default for files, and non-image paste is left alone.
  expect(dispatch('dragover', transfer([first])).defaultPrevented).toBe(true)
  expect(dispatch('dragover', undefined).defaultPrevented).toBe(false)
  expect(dispatch('drop', undefined).defaultPrevented).toBe(false)
  expect(dispatch('drop', transfer([new File(['x'], 'a.txt', { type: 'text/plain' })])).defaultPrevented).toBe(false)
  expect(dispatch('paste', undefined, 'clipboardData').defaultPrevented).toBe(false)
  // The file picker accepts up to four pending images.
  let picked!: HTMLInputElement
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
    picked = this
  })
  await click('添加图片')
  const data = transfer(Array.from({ length: 5 }, () => first))
  Object.defineProperty(picked, 'files', { value: data.files })
  picked.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(7))
  await see('已就绪')
  // Cancelling the picker (no files) is harmless.
  await click('添加图片')
  Object.defineProperty(picked, 'files', { value: null })
  picked.dispatchEvent(new Event('change'))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(fetchMock).toHaveBeenCalledTimes(7)
})

it('handles several pending images and a failure beside a ready image', async () => {
  const { onSend } = composerSetup()
  await shown('textbox', '消息')
  const gates = [deferred<Response>(), deferred<Response>()]
  let call = 0
  const fetchMock = vi.fn<typeof fetch>(() => gates[call++]!.promise)
  vi.stubGlobal('fetch', fetchMock)
  const file = await imageFile()
  dispatch('paste', transfer([file, file]), 'clipboardData')
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  gates[0]!.resolve(Response.json({ id }))
  await see('已就绪')
  gates[1]!.reject(new Error('offline'))
  await see('上传失败')
  await fill('消息', '')
  await press('{Enter}')
  await vi.waitFor(() =>
    expect(onSend).toHaveBeenCalledWith('[图片]', [expect.objectContaining({ type: 'x-image', id })]),
  )
  await gone('已就绪')
  await click('移除图片')
  await gone('上传失败')
})

it('sends image parts from a direct chat and renders them in the message list', async () => {
  const direct = fakeDirect()
  app(direct)
  const peer = { pubkey: 'a'.repeat(64), name: 'Alice', messages: [{ id: '0', mine: false, text: 'hi', time: 1000 }], request: false, unread: 0 }
  publish(direct, [peer])
  await openRow('Alice')
  await shown('textbox', '消息')
  let uploaded: Uint8Array | undefined
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    if (input === '/local/v1/images') {
      uploaded = new Uint8Array(await new Response(init!.body).arrayBuffer())
      return Response.json({ id })
    }
    if (input === '/local/v1/images/' + id) return new Response(uploaded as BodyInit)
    if (input === '/local/v1/images/claim') return Response.json({ claimed: 1 })
    return new Response('no', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  dispatch('paste', transfer([await imageFile()]), 'clipboardData')
  await see('已就绪')
  await fill('消息', '')
  await press('{Enter}')
  await vi.waitFor(() => expect(direct.send).toHaveBeenCalled())
  const call = vi.mocked(direct.send).mock.calls[0]!
  expect(call[0]).toBe(peer.pubkey)
  expect(call[1]).toBe('[图片]')
  expect(call[2]).toBeUndefined()
  const part = call[3]![0] as ImagePart
  expect(part).toMatchObject({ type: 'x-image', id })
  publish(direct, [
    {
      ...peer,
      messages: [
        { id: '0', mine: false, text: 'hi', time: 1000 },
        { id: 'm1', mine: true, text: '[图片]', time: 1234, parts: [part] },
      ],
    },
  ])
  await shown('img', '图片')
  await gone('[图片]')
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
  expect(fetchMock.mock.calls.map((call) => call[0])).toContain('/local/v1/images/claim')
})

it('shows upload failures, sends text without them and handles abort on unmount', async () => {
  const { onSend } = composerSetup()
  await shown('textbox', '消息')
  const reject = deferred<Response>()
  const failing = vi.fn<typeof fetch>(() => reject.promise)
  vi.stubGlobal('fetch', failing)
  const file = await imageFile()
  dispatch('paste', transfer([file]), 'clipboardData')
  await see('上传中…')
  await vi.waitFor(() => expect(failing).toHaveBeenCalled())
  reject.reject(new Error('offline'))
  await see('上传失败')
  await press('{Enter}')
  expect(onSend).not.toHaveBeenCalled()
  await fill('消息', 'hello')
  await press('{Enter}')
  await vi.waitFor(() => expect(onSend).toHaveBeenCalledWith('hello'))
  await click('移除图片')
  await gone('上传失败')
  // An unmounted composer ignores a late failure.
  const late = deferred<Response>()
  const lateFetch = vi.fn<typeof fetch>(() => late.promise)
  vi.stubGlobal('fetch', lateFetch)
  dispatch('paste', transfer([file]), 'clipboardData')
  await see('上传中…')
  await vi.waitFor(() => expect(lateFetch).toHaveBeenCalled())
  close()
  late.reject(new Error('offline'))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(editor()).toBeDefined()
})
