import { expect, it, vi } from 'vitest'
import { announced, exposed, install, see } from './canvas'

vi.mock('../../src/direct', async (original) => ({
  ...(await original<typeof import('../../src/direct')>()),
  createDirect: () => {
    throw new Error('sensitive identity material')
  },
}))

// The entry module runs once per page, so this case needs its own file.
it('gives safe advice when the identity cannot be opened', async () => {
  install()
  await import('../../src/main')
  await see(/无法打开本地身份。请使用 HTTPS/)
  expect(announced()).toContain('HTTPS')
  expect(exposed()).not.toContain('sensitive')
})
