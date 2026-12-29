import { type NostrEvent } from 'nostr-tools/pure'
import WebSocket from 'ws'

/** WebSocket test client that buffers frames and lets tests await specific ones. */
export class TestClient {
  readonly ws: WebSocket
  readonly frames: unknown[][] = []
  #waiters: { match: (f: unknown[]) => boolean; resolve: (f: unknown[]) => void }[] = []

  private constructor(ws: WebSocket) {
    this.ws = ws
    ws.on('message', (data) => {
      const frame = JSON.parse(String(data)) as unknown[]
      this.frames.push(frame)
      for (const waiter of [...this.#waiters]) {
        if (waiter.match(frame)) {
          this.#waiters.splice(this.#waiters.indexOf(waiter), 1)
          waiter.resolve(frame)
        }
      }
    })
  }

  static async connect(url: string): Promise<TestClient> {
    const ws = new WebSocket(url)
    const client = new TestClient(ws)
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve())
      ws.once('error', reject)
    })
    return client
  }

  send(frame: unknown): void {
    this.ws.send(typeof frame === 'string' ? frame : JSON.stringify(frame))
  }

  /** Resolves with the first frame (already received or future) matching `match`. */
  wait(match: (f: unknown[]) => boolean, timeoutMs = 3000): Promise<unknown[]> {
    const existing = this.frames.find(match)
    if (existing) {
      this.frames.splice(this.frames.indexOf(existing), 1)
      return Promise.resolve(existing)
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for frame')), timeoutMs)
      this.#waiters.push({
        match,
        resolve: (f) => {
          clearTimeout(timer)
          this.frames.splice(this.frames.indexOf(f), 1)
          resolve(f)
        },
      })
    })
  }

  type(type: string, id?: string): Promise<unknown[]> {
    return this.wait((f) => f[0] === type && (id === undefined || f[1] === id))
  }

  async challenge(): Promise<string> {
    return (await this.type('AUTH'))[1] as string
  }

  /** Collects EVENT payloads for `subId` until its EOSE / CLOSED. */
  async collect(subId: string): Promise<{ events: NostrEvent[]; end: unknown[] }> {
    const end = await this.wait((f) => (f[0] === 'EOSE' || f[0] === 'CLOSED') && f[1] === subId)
    const events = this.frames.filter((f) => f[0] === 'EVENT' && f[1] === subId).map((f) => f[2] as NostrEvent)
    for (const f of this.frames.filter((f) => f[0] === 'EVENT' && f[1] === subId)) this.frames.splice(this.frames.indexOf(f), 1)
    return { events, end }
  }

  close(): void {
    this.ws.close()
  }
}

export const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
