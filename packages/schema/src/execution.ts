export type TraceItem = {
  seq: number
  at: number
  run: number
  title: string
  detail?: string
  failed?: true
}
export type TracePage = { items: TraceItem[]; next?: number; incomplete?: true }

export type LiveExecution = {
  turnId: string
  messageId: string
  revision: number
  detail: string
  truncated: boolean
  calls: number
  recent: { id: string; name: string; status: string; preview?: string }[]
}
