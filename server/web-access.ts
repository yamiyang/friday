import { lookup } from 'node:dns'
import { request as plain } from 'node:http'
import { request as secure } from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import { Readable } from 'node:stream'

const blocked = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const)
  blocked.addSubnet(network, prefix)
for (const [network, prefix] of [
  ['::', 127],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(network, prefix, 'ipv6')
const isPrivate = (address: string) => blocked.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')

export const loopback = (host: string) => ['127.0.0.1', '[::1]', 'localhost'].includes(host)

/** Check the addresses that the connection will really use, so a name cannot change in between. */
export function publicLookup(resolve: typeof lookup): LookupFunction {
  return (host, options, done) =>
    resolve(host, { ...options, all: true }, (error, addresses) => {
      if (!error && addresses.some(({ address }) => isPrivate(address)))
        return done(Error('BLOCKED_ADDRESS'), [])
      done(error, addresses)
    })
}

/**
 * Network access for third-party agents. Public addresses need HTTPS. Only an address that names
 * this computer may use HTTP, because the owner typed it. Redirects are returned, never followed.
 */
export async function webSend(request: Request): Promise<Response> {
  const { protocol, hostname } = new URL(request.url)
  const local = loopback(hostname)
  const literal = hostname.replace(/^\[|\]$/g, '')
  if (!local && (protocol !== 'https:' || (isIP(literal) && isPrivate(literal))))
    throw Error('BLOCKED_ADDRESS')
  const body = Buffer.from(await request.arrayBuffer())
  return new Promise((resolve, reject) => {
    const send = protocol === 'https:' ? secure : plain
    const { method, signal } = request
    const headers = Object.fromEntries(request.headers)
    const guard = local ? {} : { lookup: publicLookup(lookup), autoSelectFamily: true }
    send(request.url, { method, headers, signal, ...guard }, (response) => {
      const status = response.statusCode!
      // These replies cannot have content, and the constructor refuses a stream for them.
      const content = [204, 205, 304].includes(status)
        ? (response.resume(), null)
        : (Readable.toWeb(response) as ReadableStream<Uint8Array>)
      const entries = Object.entries(response.headers).map(([name, value]) => [name, String(value)])
      resolve(new Response(content, { status, headers: Object.fromEntries(entries) }))
    })
      .once('error', reject)
      .end(body)
  })
}
