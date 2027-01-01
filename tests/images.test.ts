import { DatabaseSync } from 'node:sqlite'
import { webcrypto } from 'node:crypto'
import { Readable } from 'node:stream'
import { chmodSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import {
  createImages,
  ImageError,
  imageSchema,
  readImageBody,
  validateImageHeaders,
  type ImageOptions,
} from '../server/images'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function setup(options: ImageOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'friday-images-'))
  dirs.push(root)
  const db = new DatabaseSync(':memory:')
  db.exec(imageSchema)
  return { root, db, images: createImages(db, root, options) }
}
const headers = {
  'content-type': 'image/png',
  'x-image-width': '10',
  'x-image-height': '20',
  'x-image-magic': '89504e470d0a1a0a',
}
const info = { mime: 'image/png' as const, width: 10, height: 20 }

test('validates upload headers, dimensions, magic and size limits', () => {
  expect(validateImageHeaders(headers)).toEqual(info)
  expect(validateImageHeaders({ ...headers, 'content-type': 'image/jpeg; charset=x', 'x-image-magic': 'ffd8ff' })).toEqual({ ...info, mime: 'image/jpeg' })
  expect(validateImageHeaders({ ...headers, 'content-type': 'IMAGE/WEBP', 'x-image-magic': '524946460000000057454250' })).toEqual({ ...info, mime: 'image/webp' })
  for (const bad of [
    [{ ...headers, 'content-type': 'image/gif' }, 415, 'UNSUPPORTED_IMAGE'],
    [{ ...headers, 'content-type': ['image/png'] }, 400, 'BAD_IMAGE'],
    [{ ...headers, 'x-image-width': '0' }, 400, 'BAD_IMAGE'],
    [{ ...headers, 'x-image-width': '8193' }, 400, 'BAD_IMAGE'],
    [{ ...headers, 'x-image-width': '5000', 'x-image-height': '5000' }, 400, 'BAD_IMAGE'],
    [{ ...headers, 'x-image-height': undefined }, 400, 'BAD_IMAGE'],
    [{ ...headers, 'x-image-magic': '00000000' }, 400, 'BAD_IMAGE'],
    [{ ...headers, 'x-image-magic': '89504e4' }, 400, 'BAD_IMAGE'],
    [{ ...headers, 'x-image-magic': 'z'.repeat(8) }, 400, 'BAD_IMAGE'],
    [{ ...headers, 'x-image-magic': '89'.repeat(40) }, 400, 'BAD_IMAGE'],
  ] as const) {
    try {
      validateImageHeaders(bad[0] as Record<string, string | string[] | undefined>)
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(ImageError)
      expect(error).toMatchObject({ status: bad[1], code: bad[2] })
    }
  }
})

test('reads a bounded raw body and rejects oversized or broken streams', async () => {
  expect((await readImageBody(Readable.from([Buffer.from('ab'), Buffer.from('cd')]) as never, 4))?.toString()).toBe('abcd')
  expect(await readImageBody(Readable.from([Buffer.from('abcde')]) as never, 4)).toBeUndefined()
  const broken = {
    resume() {},
    iterator: () => ({
      async *[Symbol.asyncIterator]() {
        yield Buffer.from('x')
        throw Error('closed')
      },
    }),
  }
  await expect(readImageBody(broken as never, 10)).rejects.toMatchObject({
    status: 400,
    code: 'BAD_REQUEST',
  })
})

test('stores encrypted images atomically and serves only the owner', () => {
  const { root, db, images } = setup({ now: () => 100 })
  const saved = images.save('owner', Buffer.from('ciphertext'), info)
  expect(saved).toMatchObject({ ...info, size: 10 })
  const file = join(root, 'images', saved.id)
  expect(readFileSync(file, 'utf8')).toBe('ciphertext')
  expect(lstatSync(file).mode & 0o777).toBe(0o600)
  expect(lstatSync(join(root, 'images')).mode & 0o777).toBe(0o700)
  expect(images.get('owner', saved.id)).toMatchObject({ ...info, size: 10 })
  expect(images.get('owner', saved.id)?.data.toString()).toBe('ciphertext')
  expect(images.get('other', saved.id)).toBeUndefined()
  expect(images.get('owner', '../secret')).toBeUndefined()
  expect(images.get('owner', '11111111-1111-4111-8111-111111111111')).toBeUndefined()
  // A missing, linked or resized file never leaks a partial response.
  unlinkSync(file)
  expect(images.get('owner', saved.id)).toBeUndefined()
  const second = images.save('owner', Buffer.from('second'), info)
  const secondFile = join(root, 'images', second.id)
  unlinkSync(secondFile)
  symlinkSync(file, secondFile)
  expect(images.get('owner', second.id)).toBeUndefined()
  unlinkSync(secondFile)
  writeFileSync(secondFile, 'changed')
  expect(images.get('owner', second.id)).toBeUndefined()
  expect(db.prepare('SELECT count(*) AS n FROM images').get()).toEqual({ n: 2 })
})

test('rejects empty, oversized, over-quota and unwritable stores without leaving temporary files', () => {
  const { root, db, images } = setup({ maxBytes: 4, maxFiles: 1, maxOwnerBytes: 4 })
  for (const [work, status, code] of [
    [() => images.save('owner', Buffer.alloc(0), info), 400, 'EMPTY_IMAGE'],
    [() => images.save('owner', Buffer.alloc(5), info), 413, 'TOO_LARGE'],
  ] as const) {
    try {
      work()
      expect.unreachable()
    } catch (error) {
      expect(error).toMatchObject({ status, code })
    }
  }
  images.save('owner', Buffer.from('1234'), info)
  expect(() => images.save('owner', Buffer.from('1'), info)).toThrow('IMAGE_QUOTA')
  const count = setup({ maxFiles: 1, maxBytes: 10 })
  count.images.save('owner', Buffer.from('1234'), info)
  expect(() => count.images.save('owner', Buffer.from('1'), info)).toThrow('IMAGE_QUOTA')
  expect(count.images.save('other', Buffer.from('1'), info).size).toBe(1)
  const bytes = setup({ maxFiles: 5, maxOwnerBytes: 4 })
  bytes.images.save('owner', Buffer.from('1234'), info)
  expect(() => bytes.images.save('owner', Buffer.from('1'), info)).toThrow('IMAGE_QUOTA')
  expect(bytes.images.save('other', Buffer.from('1234'), info).size).toBe(4)
  // A directory that cannot be created or written fails closed.
  const blocked = setup()
  mkdirSync(join(blocked.root, 'images'))
  chmodSync(join(blocked.root, 'images'), 0o500)
  try {
    expect(() => blocked.images.save('owner', Buffer.from('x'), info)).toThrow('IMAGE_STORE')
  } finally {
    chmodSync(join(blocked.root, 'images'), 0o700)
  }
  const linked = setup()
  mkdirSync(join(linked.root, 'target'))
  symlinkSync(join(linked.root, 'target'), join(linked.root, 'images'))
  expect(() => linked.images.save('owner', Buffer.from('x'), info)).toThrow('IMAGE_STORE')
  const missing = setup()
  missing.db.exec('DROP TABLE images')
  expect(() => missing.images.save('owner', Buffer.from('x'), info)).toThrow('IMAGE_STORE')
  const broken = setup()
  broken.db.exec("CREATE TRIGGER fail BEFORE INSERT ON images BEGIN SELECT RAISE(ABORT, 'no'); END")
  expect(() => broken.images.save('owner', Buffer.from('x'), info)).toThrow('IMAGE_STORE')
  expect(broken.db.prepare("SELECT 1").get()).toBeDefined()
  // The failed insert removed its file.
  const files = join(broken.root, 'images')
  expect(lstatSync(files).isDirectory()).toBe(true)
  expect(db.prepare('SELECT count(*) AS n FROM images').get()).toEqual({ n: 1 })
})

test('claims images to messages and removes them with their session', () => {
  const { root, db, images } = setup({ now: () => 100 })
  const a = images.save('owner', Buffer.from('a'), info)
  const b = images.save('owner', Buffer.from('b'), info)
  expect(images.claim('owner', [], { agent: 'agent', session: 's', messageId: 'm' })).toBe(0)
  expect(images.claim('owner', [a.id, b.id, 'missing'], { agent: 'agent', session: 's', messageId: 'm' })).toBe(2)
  expect(images.claim('owner', [a.id], { agent: 'other', session: 'x', messageId: 'y' })).toBe(0)
  expect(db.prepare('SELECT agent,session,message_id FROM images WHERE id=?').get(a.id)).toEqual({
    agent: 'agent',
    session: 's',
    message_id: 'm',
  })
  expect(images.removeSession('owner', 'agent', 'missing')).toBe(0)
  expect(images.removeSession('owner', 'agent', 's')).toBe(2)
  expect(lstatSync(join(root, 'images', a.id), { throwIfNoEntry: false })).toBeUndefined()
  expect(db.prepare('SELECT count(*) AS n FROM images').get()).toEqual({ n: 0 })
})

test('cleans only unclaimed images older than a day and tolerates missing files', () => {
  let time = 1000
  const { root, db, images } = setup({ now: () => time })
  const old = images.save('owner', Buffer.from('old'), info)
  time = 2000
  const fresh = images.save('owner', Buffer.from('new'), info)
  const claimed = images.save('owner', Buffer.from('claimed'), info)
  images.claim('owner', [claimed.id], { agent: 'agent', session: 's', messageId: 'm' })
  unlinkSync(join(root, 'images', old.id))
  expect(images.cleanup(1000 + 24 * 60 * 60 * 1000 - 1)).toBe(0)
  expect(images.cleanup(1000 + 24 * 60 * 60 * 1000)).toBe(1)
  expect(db.prepare('SELECT id FROM images ORDER BY created').all().map((row) => row.id)).toEqual([fresh.id, claimed.id])
  expect(images.cleanup(1e15)).toBe(1)
  expect(db.prepare('SELECT id FROM images').all().map((row) => row.id)).toEqual([claimed.id])
})

test('decrypts a stored image into a base64 Being attachment after validating metadata and magic', async () => {
  const { images } = setup()
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  const key = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt'])
  const iv = webcrypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, png))
  const raw = new Uint8Array(await webcrypto.subtle.exportKey('raw', key))
  const saved = images.save('owner', ciphertext, info)
  const part = {
    type: 'x-image' as const,
    id: saved.id,
    key: Buffer.from(raw).toString('base64url'),
    iv: Buffer.from(iv).toString('base64url'),
    mime: 'image/png' as const,
    width: 10,
    height: 20,
  }
  expect(images.attachment('owner', part)).toEqual({ mime: 'image/png', data: png.toString('base64') })
  expect(images.attachment('other', part)).toBeUndefined()
  expect(images.attachment('owner', { ...part, width: 11 })).toBeUndefined()
  expect(images.attachment('owner', { ...part, height: 21 })).toBeUndefined()
  expect(images.attachment('owner', { ...part, mime: 'image/jpeg' })).toBeUndefined()
  expect(images.attachment('owner', { ...part, key: 'short' })).toBeUndefined()
  expect(images.attachment('owner', { ...part, iv: 'short' })).toBeUndefined()
  expect(images.attachments('owner', undefined)).toEqual([])
  expect(images.attachments('owner', [part, { ...part, id: '22222222-2222-4222-8222-222222222222' }])).toEqual([
    { mime: 'image/png', data: png.toString('base64') },
  ])
  const wrongMagic = new Uint8Array(
    await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])),
  )
  const wrong = images.save('owner', wrongMagic, info)
  expect(images.attachment('owner', { ...part, id: wrong.id })).toBeUndefined()
  const broken = Buffer.from(ciphertext)
  broken[broken.length - 1]! ^= 1
  const corrupt = images.save('owner', broken, info)
  expect(images.attachment('owner', { ...part, id: corrupt.id })).toBeUndefined()
})
