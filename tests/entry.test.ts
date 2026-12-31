import { expect, it, vi } from 'vitest'
import { startChat } from '../server/shared'
vi.mock('../server/shared', () => ({ startChat: vi.fn() }))

it('starts the integrated host and releases resources once even on repeated shutdown', async () => {
  const close = vi.fn(async () => {})
  vi.mocked(startChat).mockResolvedValue({ port: 8080, close })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const existing = process.listeners('SIGTERM')
  try {
    await import('../scripts/chat')
    expect(startChat).toHaveBeenCalledWith(process.env)
    expect(log).toHaveBeenCalledWith('Friday Chat listening on port', 8080)
    const stop = process.listeners('SIGTERM').find((fn) => !existing.includes(fn))!
    stop('SIGTERM')
    stop('SIGTERM')
    expect(close).toHaveBeenCalledTimes(1)
    expect(process.listeners('SIGINT')).not.toContain(stop)
    expect(process.listeners('SIGTERM')).not.toContain(stop)
  } finally {
    log.mockRestore()
  }
})
