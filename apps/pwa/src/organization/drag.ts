export const rowHeight = 40
type Target = { id: string }

export function drag(
  move: (id: string, parent: string | null) => void,
  select: (id: string) => void,
) {
  let pressed: string | undefined
  const index = (y: number) => Math.floor(y / rowHeight)
  return {
    down(rows: readonly Target[], y: number) {
      pressed = rows[index(y) - 1]?.id
    },
    up(rows: readonly Target[], y: number) {
      const source = pressed
      pressed = undefined
      const row = index(y)
      if (!source || row < 0 || row > rows.length) return
      const parent = rows[row - 1]?.id ?? null
      if (source === parent) select(source)
      else move(source, parent)
    },
    cancel() {
      pressed = undefined
    },
  }
}
