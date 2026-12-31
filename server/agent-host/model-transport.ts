import { setTimeout as wait } from 'node:timers/promises'

type Options = { attempts?: number; delayMs?: number }

// Only failures that happened before a response stream began. A started stream stays live.
const retryable = (status: number) =>
  status === 408 || status === 429 || (status >= 500 && status <= 599 && status !== 501)

/** Retry model requests that fail before their response stream begins. */
export function resilientTransport(transport: typeof fetch, options: Options = {}): typeof fetch {
  const attempts = options.attempts ?? 3
  const delayMs = options.delayMs ?? 200
  return async (input, init) => {
    for (let attempt = 1; ; attempt++) {
      const signal = init?.signal ?? undefined
      let response: Response
      try {
        response = await transport(input, init)
      } catch (error) {
        if (attempt >= attempts || signal?.aborted) throw error
        await wait(delayMs * attempt, undefined, { signal })
        continue
      }
      if (attempt >= attempts || !retryable(response.status) || signal?.aborted) return response
      await response.body?.cancel().catch(() => undefined)
      await wait(delayMs * attempt, undefined, { signal })
    }
  }
}
