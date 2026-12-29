import { npubOf } from '@friday/core'

const pad = (n: number) => String(n).padStart(2, '0')

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** Whole calendar days between two instants in local time (0 = same day). */
export function daysBetween(unix: number, now: Date): number {
  return Math.round((startOfDay(now) - startOfDay(new Date(unix * 1000))) / 86_400_000)
}

export function clock(unix: number): string {
  const d = new Date(unix * 1000)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Compact time for the conversation list. */
export function listTime(unix: number, now: Date): string {
  const days = daysBetween(unix, now)
  const d = new Date(unix * 1000)
  if (days === 0) return clock(unix)
  if (days === 1) return '昨天'
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

/** Day separator label inside a conversation. */
export function dayLabel(unix: number, now: Date): string {
  const days = daysBetween(unix, now)
  if (days === 0) return '今天'
  if (days === 1) return '昨天'
  const d = new Date(unix * 1000)
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

/** Plain one-line preview of Markdown text. */
export function previewText(text: string, max = 80): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, '[代码]')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '[图片]')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export function shortNpub(pubkey: string): string {
  const npub = npubOf(pubkey)
  return `${npub.slice(0, 12)}…${npub.slice(-6)}`
}
