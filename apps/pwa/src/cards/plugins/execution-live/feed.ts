import type { LiveExecution } from '@friday/schema'

type Call = LiveExecution['recent'][number]
type Entry = { key: number; call: Call } | { key: number; text: string }
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

// The server sends a sliding window, not deltas. Keep the visible prefix still when
// the 2,000-character window advances and animate only the newly arrived suffix.
function added(previous: string, next: string, truncated: boolean) {
  if (previous && next.startsWith(previous)) return next.slice(previous.length)
  if (truncated) {
    for (
      let start = previous.indexOf(next[0]!);
      start >= 0;
      start = previous.indexOf(next[0]!, start + 1)
    ) {
      const suffix = previous.slice(start)
      if (next.startsWith(suffix)) return next.slice(suffix.length)
    }
  }
  return (truncated ? '…' : '') + next
}

export function createFeed() {
  const rows: Entry[] = []
  let key = 0
  let previous = ''
  let recentIds = new Set<string>()
  let typing: { row: { text: string }; chars: string[]; start: number; count: number } | undefined

  // A new snapshot catches up from the visible text rather than restarting the animation.
  function update(live: Pick<LiveExecution, 'detail' | 'recent' | 'truncated'>, now: number) {
    for (const call of live.recent) {
      const row = rows.find((item) => 'call' in item && item.call.id === call.id)
      if (row && 'call' in row) row.call = call
      else if (!recentIds.has(call.id)) rows.push({ key: ++key, call })
    }
    recentIds = new Set(live.recent.map((call) => call.id))
    const { detail, truncated } = live
    if (detail && detail !== previous) {
      const delta = added(previous, detail, truncated)
      const last = rows.at(-1)
      let row: { key: number; text: string }
      if (previous && last && 'text' in last && last.text.length < 2000 && !delta.startsWith('…')) {
        row = last
      } else {
        row = { key: ++key, text: '' }
        rows.push(row)
      }
      const chars = Array.from(graphemes.segment(delta), (part) => part.segment)
      if (typing) {
        const pending = typing.chars.slice(typing.count)
        if (typing.row === row) chars.unshift(...pending)
        else typing.row.text += pending.join('')
      }
      typing = { row, chars, start: now, count: 0 }
    }
    previous = detail
    // Preserve a little scrollback across steps, not an unbounded copy of the trace.
    if (rows.length > 12) rows.splice(0, rows.length - 12)
  }
  function advance(now: number) {
    if (!typing) return false
    const { row, chars, start, count } = typing
    const end = Math.min(chars.length, Math.ceil((chars.length * Math.max(0, now - start)) / 200))
    row.text += chars.slice(count, end).join('')
    typing.count = end
    if (end === chars.length) typing = undefined
    return true
  }
  return { rows, update, advance }
}
