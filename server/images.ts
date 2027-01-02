import { createDecipheriv, randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { IncomingMessage } from 'node:http'
import { IMAGE_MIMES, type ImagePart } from '../packages/schema/src/message'

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024
export const MAX_IMAGE_DIMENSION = 8192
export const MAX_IMAGE_PIXELS = 16_000_000
export const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000
export const MAX_IMAGE_PARTS = 4
export const MAX_IMAGES_PER_OWNER = 100
export const MAX_OWNER_IMAGE_BYTES = 64 * 1024 * 1024

export const imageSchema = `
CREATE TABLE IF NOT EXISTS images (
  owner TEXT NOT NULL,
  id TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  size INTEGER NOT NULL,
  created INTEGER NOT NULL,
  agent TEXT,
  session TEXT,
  message_id TEXT
);
CREATE INDEX IF NOT EXISTS images_owner ON images(owner);
CREATE INDEX IF NOT EXISTS images_session ON images(owner,agent,session);
`

export type ImageMime = (typeof IMAGE_MIMES)[number]
export type ImageInfo = { mime: ImageMime; width: number; height: number }
export type StoredImage = ImageInfo & { id: string; size: number }
export type ImageAttachment = { mime: ImageMime; data: string }
export type ImageMetadata = { agent: string; session: string; messageId: string }
export type ImageOptions = {
  maxBytes?: number
  maxFiles?: number
  maxOwnerBytes?: number
  now?: () => number
}

export class ImageError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const magic: Record<ImageMime, RegExp> = {
  'image/png': /^89504e470d0a1a0a/i,
  'image/jpeg': /^ffd8ff/i,
  'image/webp': /^52494646[0-9a-f]{8}57454250/i,
}

function header(value: string | string[] | undefined) {
  if (typeof value !== 'string') throw new ImageError(400, 'BAD_IMAGE')
  return value
}

function dimension(value: string | string[] | undefined) {
  const raw = header(value)
  if (!/^[1-9][0-9]{0,4}$/.test(raw)) throw new ImageError(400, 'BAD_IMAGE')
  const number = Number(raw)
  if (number > MAX_IMAGE_DIMENSION) throw new ImageError(400, 'BAD_IMAGE')
  return number
}

export function validateImageHeaders(
  headers: Record<string, string | string[] | undefined>,
  contentType = headers['content-type'],
): ImageInfo {
  const mime = header(contentType).split(';', 1)[0]!.trim().toLowerCase()
  if (!(IMAGE_MIMES as readonly string[]).includes(mime)) throw new ImageError(415, 'UNSUPPORTED_IMAGE')
  const width = dimension(headers['x-image-width'])
  const height = dimension(headers['x-image-height'])
  if (width * height > MAX_IMAGE_PIXELS) throw new ImageError(400, 'BAD_IMAGE')
  const bytes = header(headers['x-image-magic'])
  if (bytes.length > 64 || bytes.length % 2 || !/^[0-9a-f]+$/i.test(bytes))
    throw new ImageError(400, 'BAD_IMAGE')
  if (!magic[mime as ImageMime].test(bytes)) throw new ImageError(400, 'BAD_IMAGE')
  return { mime: mime as ImageMime, width, height }
}

export async function readImageBody(req: IncomingMessage, limit = MAX_IMAGE_BYTES) {
  const chunks: Buffer[] = []
  let length = 0
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      length += chunk.length
      if (length > limit) {
        req.resume()
        return undefined
      }
      chunks.push(chunk)
    }
  } catch {
    throw new ImageError(400, 'BAD_REQUEST')
  }
  return Buffer.concat(chunks)
}

type Row = {
  id: string
  mime: ImageMime
  width: number
  height: number
  size: number
}

export function createImages(db: DatabaseSync, root: string, options: ImageOptions = {}) {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES
  const maxFiles = options.maxFiles ?? MAX_IMAGES_PER_OWNER
  const maxOwnerBytes = options.maxOwnerBytes ?? MAX_OWNER_IMAGE_BYTES
  const now = options.now ?? Date.now
  const directory = join(root, 'images')

  function ensureDirectory() {
    const info = lstatSync(directory, { throwIfNoEntry: false })
    if (!info) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      chmodSync(directory, 0o700)
    } else if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new ImageError(500, 'IMAGE_STORE')
    }
  }

  function removeFiles(ids: readonly string[]) {
    for (const id of ids) {
      try {
        unlinkSync(join(directory, id))
      } catch {
        // The row is already gone; a missing file must not block cleanup.
      }
    }
  }

  function save(owner: string, data: Uint8Array, info: ImageInfo): StoredImage {
    if (!data.length) throw new ImageError(400, 'EMPTY_IMAGE')
    if (data.length > maxBytes) throw new ImageError(413, 'TOO_LARGE')
    let used: { count: number; total: number }
    try {
      used = db
        .prepare('SELECT count(*) AS count, coalesce(sum(size), 0) AS total FROM images WHERE owner=?')
        .get(owner) as { count: number; total: number }
    } catch {
      throw new ImageError(500, 'IMAGE_STORE')
    }
    if (used.count >= maxFiles || used.total + data.length > maxOwnerBytes)
      throw new ImageError(413, 'IMAGE_QUOTA')
    ensureDirectory()
    const id = randomUUID()
    const target = join(directory, id)
    const temporary = join(directory, '.' + id + '.tmp')
    try {
      const descriptor = openSync(
        temporary,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      )
      try {
        writeSync(descriptor, data)
        fsyncSync(descriptor)
      } finally {
        closeSync(descriptor)
      }
      renameSync(temporary, target)
    } catch {
      try {
        unlinkSync(temporary)
      } catch {
        // The temporary file was already renamed or never created.
      }
      throw new ImageError(500, 'IMAGE_STORE')
    }
    try {
      db.prepare(
        'INSERT INTO images(owner,id,mime,width,height,size,created) VALUES(?,?,?,?,?,?,?)',
      ).run(owner, id, info.mime, info.width, info.height, data.length, now())
    } catch {
      removeFiles([id])
      throw new ImageError(500, 'IMAGE_STORE')
    }
    return { id, ...info, size: data.length }
  }

  function get(owner: string, id: string) {
    if (!UUID.test(id)) return undefined
    const row = db
      .prepare('SELECT id,mime,width,height,size FROM images WHERE owner=? AND id=?')
      .get(owner, id) as Row | undefined
    if (!row) return undefined
    let descriptor: number | undefined
    try {
      descriptor = openSync(
        join(directory, id),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      )
      const stat = fstatSync(descriptor)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== row.size) return undefined
      return {
        data: readFileSync(descriptor),
        mime: row.mime,
        width: row.width,
        height: row.height,
        size: row.size,
      }
    } catch {
      return undefined
    } finally {
      if (descriptor !== undefined) closeSync(descriptor)
    }
  }

  function claim(owner: string, ids: readonly string[], metadata: ImageMetadata) {
    const update = db.prepare(
      'UPDATE images SET agent=?, session=?, message_id=? WHERE owner=? AND id=? AND message_id IS NULL',
    )
    let changed = 0
    for (const id of ids)
      changed += Number(
        update.run(metadata.agent, metadata.session, metadata.messageId, owner, id).changes,
      )
    return changed
  }

  function removeSession(owner: string, agent: string, session: string) {
    const rows = db
      .prepare('SELECT id FROM images WHERE owner=? AND agent=? AND session=?')
      .all(owner, agent, session) as { id: string }[]
    if (!rows.length) return 0
    db.prepare('DELETE FROM images WHERE owner=? AND agent=? AND session=?').run(owner, agent, session)
    removeFiles(rows.map((row) => row.id))
    return rows.length
  }

  function removeAgent(owner: string, agent: string) {
    const rows = db
      .prepare('SELECT id FROM images WHERE owner=? AND agent=?')
      .all(owner, agent) as { id: string }[]
    if (!rows.length) return 0
    db.prepare('DELETE FROM images WHERE owner=? AND agent=?').run(owner, agent)
    removeFiles(rows.map((row) => row.id))
    return rows.length
  }

  function attachment(owner: string, part: ImagePart): ImageAttachment | undefined {
    const stored = get(owner, part.id)
    if (!stored || stored.mime !== part.mime || stored.width !== part.width || stored.height !== part.height)
      return undefined
    try {
      const key = Buffer.from(part.key, 'base64url')
      const iv = Buffer.from(part.iv, 'base64url')
      if (key.length !== 32 || iv.length !== 12) return undefined
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(stored.data.subarray(stored.data.length - 16))
      const plain = Buffer.concat([
        decipher.update(stored.data.subarray(0, stored.data.length - 16)),
        decipher.final(),
      ])
      if (!magic[stored.mime].test(plain.subarray(0, 12).toString('hex'))) return undefined
      return { mime: stored.mime, data: plain.toString('base64') }
    } catch {
      return undefined
    }
  }

  function attachments(owner: string, parts: readonly ImagePart[] | undefined): ImageAttachment[] {
    const result: ImageAttachment[] = []
    for (const part of parts ?? []) {
      const item = attachment(owner, part)
      if (item) result.push(item)
    }
    return result
  }

  function cleanup(at = now()) {
    const cutoff = at - ORPHAN_AGE_MS
    const rows = db
      .prepare('SELECT id FROM images WHERE message_id IS NULL AND created<=?')
      .all(cutoff) as { id: string }[]
    if (!rows.length) return 0
    db.prepare('DELETE FROM images WHERE message_id IS NULL AND created<=?').run(cutoff)
    removeFiles(rows.map((row) => row.id))
    return rows.length
  }

  return { save, get, attachment, attachments, claim, removeSession, removeAgent, cleanup }
}

export type ImageStore = ReturnType<typeof createImages>
