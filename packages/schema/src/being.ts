/** Provider failures that can clear when the same task runs again. */
export const RESUMABLE_ERRORS: ReadonlySet<string> = new Set([
  'PROVIDER_RESPONSE',
  'PROVIDER_NETWORK',
  'PROVIDER_TIMEOUT',
  'PROVIDER_RATE_LIMIT',
  'PROVIDER_UNAVAILABLE',
])

/** The next message when a Being should pick an interrupted task back up. */
export const RESUME_TASK_MESSAGE = '继续完成上一轮未完成的任务，不要重复已经执行过的操作。'
