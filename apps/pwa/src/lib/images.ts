import { IMAGE_MIMES, ImagePartSchema, type ImagePart, type Part } from '@friday/schema'
import { personalToken } from '../personal'

export const MAX_IMAGE_EDGE = 2048
export const MAX_RAW_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024

type ImageMime = (typeof IMAGE_MIMES)[number]

function toBase64Url(bytes: Uint8Array) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function fromBase64Url(value: string) {
  const binary = atob(
    value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (value.length % 4)) % 4),
  )
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function imageMagic(mime: ImageMime, bytes: Uint8Array) {
  const length = mime === 'image/png' ? 8 : mime === 'image/jpeg' ? 3 : 12
  if (bytes.length < length) throw Error('INVALID_IMAGE')
  return Array.from(bytes.subarray(0, length), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function hasImageMagic(mime: ImageMime, bytes: Uint8Array) {
  const hex = Array.from(bytes.subarray(0, 12), (byte) => byte.toString(16).padStart(2, '0')).join('')
  if (mime === 'image/png') return hex.startsWith('89504e470d0a1a0a')
  if (mime === 'image/jpeg') return hex.startsWith('ffd8ff')
  return hex.startsWith('52494646') && hex.slice(16, 24) === '57454250'
}

export async function encryptImage(
  bytes: Uint8Array,
  mime: ImageMime,
  width: number,
  height: number,
) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      bytes as BufferSource,
    ),
  )
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key))
  return {
    ciphertext,
    key: toBase64Url(raw),
    iv: toBase64Url(iv),
    mime,
    width,
    height,
    magic: imageMagic(mime, bytes),
  }
}

export async function decryptImage(part: Pick<ImagePart, 'key' | 'iv'>, ciphertext: Uint8Array) {
  const key = await crypto.subtle.importKey(
    'raw',
    fromBase64Url(part.key) as BufferSource,
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  )
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64Url(part.iv) as BufferSource },
      key,
      ciphertext as BufferSource,
    ),
  )
}

export async function prepareImage(file: Blob, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (!(IMAGE_MIMES as readonly string[]).includes(file.type) || file.size > MAX_RAW_IMAGE_BYTES)
    throw Error('INVALID_IMAGE')
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw Error('INVALID_IMAGE')
  }
  try {
    signal?.throwIfAborted()
    const scale = Math.min(1, MAX_IMAGE_EDGE / bitmap.width, MAX_IMAGE_EDGE / bitmap.height)
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw Error('INVALID_IMAGE')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, width, height)
    context.drawImage(bitmap, 0, 0, width, height)
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) => (value ? resolve(value) : reject(Error('INVALID_IMAGE'))),
        'image/jpeg',
        0.85,
      ),
    )
    signal?.throwIfAborted()
    if (blob.size > MAX_UPLOAD_BYTES) throw Error('IMAGE_TOO_LARGE')
    return { blob, mime: 'image/jpeg' as const, width, height }
  } finally {
    bitmap.close()
  }
}

export async function uploadImage(file: Blob, signal?: AbortSignal): Promise<ImagePart> {
  const prepared = await prepareImage(file, signal)
  const bytes = new Uint8Array(await prepared.blob.arrayBuffer())
  const encrypted = await encryptImage(bytes, prepared.mime, prepared.width, prepared.height)
  signal?.throwIfAborted()
  const response = await fetch('/local/v1/images', {
    method: 'POST',
    mode: 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    ...(signal && { signal }),
    headers: {
      Authorization: 'Bearer ' + personalToken(),
      'Content-Type': prepared.mime,
      'X-Image-Width': String(prepared.width),
      'X-Image-Height': String(prepared.height),
      'X-Image-Magic': encrypted.magic,
    },
    body: encrypted.ciphertext as BodyInit,
  })
  if (!response.ok) throw Error('IMAGE_UPLOAD_FAILED')
  const data = (await response.json().catch(() => null)) as { id?: unknown } | null
  const parsed = ImagePartSchema.safeParse({
    type: 'x-image',
    id: data?.id,
    key: encrypted.key,
    iv: encrypted.iv,
    mime: prepared.mime,
    width: prepared.width,
    height: prepared.height,
  })
  if (!parsed.success) throw Error('IMAGE_UPLOAD_FAILED')
  return parsed.data
}

export async function fetchImage(part: ImagePart, signal?: AbortSignal): Promise<ImageBitmap> {
  const response = await fetch('/local/v1/images/' + encodeURIComponent(part.id), {
    mode: 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + personalToken() },
    ...(signal && { signal }),
  })
  if (!response.ok) throw Error('IMAGE_UNAVAILABLE')
  const plain = await decryptImage(part, new Uint8Array(await response.arrayBuffer()))
  if (!hasImageMagic(part.mime, plain)) throw Error('INVALID_IMAGE')
  signal?.throwIfAborted()
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(new Blob([plain as BlobPart], { type: part.mime }))
  } catch {
    throw Error('INVALID_IMAGE')
  }
  if (bitmap.width !== part.width || bitmap.height !== part.height) {
    bitmap.close()
    throw Error('INVALID_IMAGE')
  }
  return bitmap
}

/** Marks direct/group images as attached so orphan cleanup keeps them. Best effort. */
export async function claimImages(ids: readonly string[]) {
  try {
    await fetch('/local/v1/images/claim', {
      method: 'POST',
      mode: 'same-origin',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + personalToken(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ids }),
    })
  } catch {
    // The message is already sent; an unclaimed image will be treated as an orphan later.
  }
}

export function imageParts(parts?: readonly Part[]): ImagePart[] {
  return (parts ?? []).flatMap((part) => {
    const parsed = ImagePartSchema.safeParse(part)
    return parsed.success ? [parsed.data] : []
  })
}

export function estimateImageHeight(parts?: readonly Part[]): number {
  return imageParts(parts).reduce(
    (total, part) =>
      total + Math.min(280, Math.max(80, Math.round((part.height / part.width) * 260))) + 8,
    0,
  )
}
