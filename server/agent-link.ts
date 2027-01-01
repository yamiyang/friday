import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Only fixed, local files can supply a pairing. Never evaluate a shell profile.
function read(path: string) {
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (!file) return
  if (
    !file.isFile() ||
    file.size > 65536 ||
    (process.getuid && (file.uid !== process.getuid() || file.mode & 0o022))
  )
    throw Error('Untrusted settings')
  return readFileSync(path, 'utf8')
}

// A browser must redeem a short-lived ticket from the launcher. Store only the
// hash of its existing profile capability, never the ticket or any credential.
export function browserLink(data: string) {
  const path = join(data, 'agent-browser')
  const saved = read(path)
  let owner = saved && /^[a-f0-9]{64}$/.test(saved) ? saved : ''
  const ticket = randomUUID()
  const expires = Date.now() + 120000
  let used = false
  const binding = {
    get owner() {
      return owner
    },
    pair(browser: string, presented: string) {
      if (used || presented !== ticket || Date.now() >= expires) return
      const temp = path + '.' + randomUUID()
      try {
        writeFileSync(temp, browser, { mode: 0o600, flag: 'wx', flush: true })
        renameSync(temp, path)
      } finally {
        rmSync(temp, { force: true })
      }
      owner = browser
      used = true
    },
  }
  return { binding, ticket }
}
