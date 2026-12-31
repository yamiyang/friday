/** Local state of one message row. It outlives the row, which is unmounted off screen. */
export type Memory = Map<string, unknown>

export function recall<T>(memory: Memory, id: string, create: () => T): T {
  if (!memory.has(id)) memory.set(id, create())
  return memory.get(id) as T
}
