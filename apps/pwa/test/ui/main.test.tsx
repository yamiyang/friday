import { expect, it, vi } from 'vitest'
import { install, shown } from './canvas'
import { fakeDirect, row } from './fixture'

const createDirect = vi.hoisted(() => vi.fn())
vi.mock('../../src/direct', async (original) => ({
  ...(await original<typeof import('../../src/direct')>()),
  createDirect,
}))
const hide = (persisted: boolean) =>
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted }))

it('starts with the local identity and stops when the page is discarded', async () => {
  const direct = fakeDirect()
  createDirect.mockReturnValue(direct)
  install()
  await import('../../src/main')
  await shown('button', row('Friday'))
  // A page kept in the back/forward cache must keep working.
  hide(true)
  expect(direct.stop).not.toHaveBeenCalled()
  hide(false)
  expect(direct.stop).toHaveBeenCalledOnce()
})
