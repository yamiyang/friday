import { createAvatar } from '@dicebear/core'
import * as avataaars from '@dicebear/avataaars'

const urls = new Map<string, string>()
/** Official DiceBear Avataaars, generated locally from the persisted public random seed. */
export function avatarUrl(seed: string): string {
  let url = urls.get(seed)
  if (!url) {
    url = `data:image/svg+xml,${encodeURIComponent(createAvatar(avataaars, { seed }).toString())}`
    urls.set(seed, url)
  }
  return url
}
