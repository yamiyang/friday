export function drag(
  move: (id: string, parent: string | null) => void,
  select: (id: string) => void,
) {
  let pressed: string | null | undefined
  return {
    down(id: string | null | undefined) {
      pressed = id
    },
    up(target: string | null | undefined) {
      const source = pressed
      pressed = undefined
      if (!source || target === undefined) return
      if (source === target) select(source)
      else move(source, target)
    },
    cancel() {
      pressed = undefined
    },
  }
}
