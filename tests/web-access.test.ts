import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, test } from 'vitest'
import { publicLookup, webSend } from '../server/web-access'

const clean: (() => unknown)[] = []
afterEach(async () => {
  while (clean.length) await clean.pop()!()
})
async function serve(listener: RequestListener) {
  const server = createServer(listener)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  clean.push(() => {
    server.closeAllConnections()
    server.close()
  })
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}

test('sends a request to a local agent and streams its reply', async () => {
  const url = await serve(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    res.writeHead(201, { 'content-type': 'text/plain' })
    res.write(req.headers['x-test'] + ':')
    setTimeout(() => res.end(body), 20)
  })
  const headers = { 'x-test': 'yes' }
  const response = await webSend(new Request(url, { method: 'POST', body: 'hi', headers }))
  expect([response.status, response.headers.get('content-type')]).toEqual([201, 'text/plain'])
  expect(await response.text()).toBe('yes:hi')
})

test('never follows a redirect and reports a reply without content', async () => {
  const url = await serve((req, res) =>
    req.url === '/empty'
      ? res.writeHead(204).end()
      : res.writeHead(302, { location: '/empty' }).end(),
  )
  expect((await webSend(new Request(url))).status).toBe(302)
  expect((await webSend(new Request(url + '/empty'))).body).toBeNull()
})

test('stops when the caller leaves', async () => {
  const url = await serve(() => {})
  const signal = AbortSignal.timeout(50)
  await expect(webSend(new Request(url, { signal }))).rejects.toThrow()
})

test.each([
  'http://agent.example',
  'https://10.0.0.8',
  'https://192.168.1.1',
  'https://169.254.169.254',
  'https://[fd00::1]',
  'https://[::ffff:10.0.0.1]',
  'https://0.0.0.0',
])('refuses %s', async (url) => {
  await expect(webSend(new Request(url))).rejects.toThrow('BLOCKED_ADDRESS')
})

test('refuses a public name that points to a private address', async () => {
  type Resolve = Parameters<typeof publicLookup>[0]
  const look = (reply: [Error | null, { address: string; family: number }[]]) => {
    const resolve = ((_: string, __: object, done: Function) => done(...reply)) as Resolve
    return new Promise((yes, no) =>
      publicLookup(resolve)('agent.example', {}, (error, found) =>
        error ? no(error) : yes(found),
      ),
    )
  }
  const good = { address: '93.184.216.34', family: 4 }
  expect(await look([null, [good]])).toEqual([good])
  const mixed = look([null, [good, { address: '127.0.0.1', family: 4 }]])
  await expect(mixed).rejects.toThrow('BLOCKED_ADDRESS')
  await expect(look([null, [{ address: '::1', family: 6 }]])).rejects.toThrow('BLOCKED_ADDRESS')
  await expect(look([Error('NO_NAME'), []])).rejects.toThrow('NO_NAME')
  // The same check protects a real request.
  await expect(webSend(new Request('https://localhost.localdomain.invalid'))).rejects.toThrow()
})
