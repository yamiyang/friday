import memo from './plugins/memo'
import status from './plugins/status'
import note from './plugins/note'
import progress from './plugins/progress'
export type { Scope } from './host/types'

export const templates = Object.fromEntries(
  [memo, status, note, progress].map((create) => [create('public').name!, create]),
)
