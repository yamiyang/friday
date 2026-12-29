import { useEffect, useState } from 'react'
import { createAvatar } from '@dicebear/core'
import * as avataaars from '@dicebear/avataaars'

/** Official DiceBear Avataaars, generated locally from the persisted public random seed. */
export function avatarUrl(seed: string): string {
  return `data:image/svg+xml,${encodeURIComponent(createAvatar(avataaars, { seed }).toString())}`
}

export function Avatar({ seed = '', size = 32 }: { seed?: string; size?: number }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [seed])
  return <span className="avatar" aria-hidden="true" style={{ width: size, height: size }}>
    {!failed && <img src={avatarUrl(seed)} alt="" width={size} height={size} loading="lazy" decoding="async" onError={() => setFailed(true)} />}
  </span>
}
