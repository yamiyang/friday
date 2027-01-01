import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ConnectOptions, Person } from '@kinyo/being/client'
import type { ImageAttachment, ImageStore } from './images'
import type { ImagePart } from '../packages/schema/src/message'
import { webChannel } from '@kinyo/being/client'
import {
  createIdentity,
  HEX64,
  importIdentity,
  signConsent,
  verifyConsent,
} from '../packages/core/src/index'
import { contactChannel, type ChannelState } from './contact-channel'
import type { Codec } from './codec'
import { loopback, webSend } from './web-access'

export const contactSchema = `
CREATE TABLE IF NOT EXISTS contact_books (
  owner TEXT NOT NULL, agent TEXT NOT NULL, payload BLOB NOT NULL,
  PRIMARY KEY(owner,agent),
  FOREIGN KEY(owner,agent) REFERENCES agents(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS deliveries (
 owner TEXT NOT NULL, agent TEXT NOT NULL, peer TEXT NOT NULL, latest INTEGER NOT NULL,
 PRIMARY KEY(owner,agent,peer),
 FOREIGN KEY(owner,agent) REFERENCES agents(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS answered (
  owner TEXT NOT NULL, agent TEXT NOT NULL, id TEXT NOT NULL,
  PRIMARY KEY(owner,agent,id),
  FOREIGN KEY(owner,agent) REFERENCES agents(owner,id) ON DELETE CASCADE
);
`

/** A credential is only for the agent at the address in `id`. */
type Contact = Person & { token?: string }
export interface Book {
  /** The key that proves who this Being is. Encrypted together with its contacts. */
  nsec: string
  /** Unix seconds. */
  created: number
  owner: string
  contacts: Contact[]
  bodyOwners?: Record<string, string>
  admitted?: Record<string, number>
  off?: true
}
export type BookStore = {
  load(): Book | undefined
  save(book: Book): void
  state: ReturnType<typeof deliveryState>
  revoke(): void
}

export function contactBook(
  db: DatabaseSync,
  owner: string,
  agent: string,
  codec: Codec,
): BookStore {
  const label = 'contacts:' + agent
  function load() {
    const row = db
      .prepare('SELECT payload FROM contact_books WHERE owner=? AND agent=?')
      .get(owner, agent)
    return row && codec.open<Book>(label, row.payload as Uint8Array)
  }
  return {
    load,
    revoke() {
      db.prepare('DELETE FROM contact_books WHERE owner=? AND agent=?').run(owner, agent)
      db.prepare('DELETE FROM deliveries WHERE owner=? AND agent=?').run(owner, agent)
      db.prepare('DELETE FROM answered WHERE owner=? AND agent=?').run(owner, agent)
    },
    save(book) {
      db.prepare(
        'INSERT INTO contact_books VALUES(?,?,?) ON CONFLICT DO UPDATE SET payload=excluded.payload',
      ).run(owner, agent, codec.seal(label, book))
    },
    state: deliveryState(db, owner, agent, () => load()!.created),
  }
}
export function deliveryState(
  db: DatabaseSync,
  owner: string,
  agent: string,
  since: () => number,
): ChannelState & { cursor(contact: string): number | undefined } {
  const peer = (contact: string) =>
    createHash('sha256')
      .update(JSON.stringify([owner, agent, contact]))
      .digest('hex')
  return {
    cursor: (contact) =>
      db
        .prepare('SELECT latest FROM deliveries WHERE owner=? AND agent=? AND peer=?')
        .get(owner, agent, peer(contact))?.latest as number | undefined,
    since,
    has: (id) =>
      !!db
        .prepare('SELECT 1 FROM answered WHERE owner=? AND agent=? AND id=?')
        .get(owner, agent, id),
    add(id, contact, at) {
      if (contact)
        db.prepare(
          'INSERT INTO deliveries VALUES(?,?,?,?) ON CONFLICT DO UPDATE SET latest=max(latest,excluded.latest)',
        ).run(owner, agent, peer(contact), at!)
      db.prepare('INSERT OR IGNORE INTO answered VALUES(?,?,?)').run(owner, agent, id)
    },
  }
}

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('INVALID_CONTACT')
}
function only(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object')
  check(Object.keys(value).every((key) => keys.includes(key)))
}
function named(value: unknown) {
  check(typeof value === 'string' && value.trim() && value.length <= 64)
  return value.trim()
}
function key(value: unknown) {
  check(typeof value === 'string' && HEX64.test(value))
  return value
}
function address(value: unknown) {
  check(typeof value === 'string' && value.length <= 2048 && URL.canParse(value))
  const { href, protocol, hostname, username, password, search, hash } = new URL(value)
  check(!username && !password && !search && !hash)
  check(protocol === 'https:' || (protocol === 'http:' && loopback(hostname)))
  return href.replace(/\/$/, '')
}

function parseContact(book: Book, value: unknown): Contact {
  only(value, ['id', 'name', 'kind', 'channel', 'plaintext', 'token'])
  const name = named(value.name)
  const { kind, channel, plaintext, token } = value
  if (channel === 'web') {
    // The operator of this agent can read everything, so the user has to accept that first.
    check(kind === 'agent' && plaintext === true)
    const id = address(value.id)
    check(token === undefined || (typeof token === 'string' && /^[!-~]{1,8192}$/.test(token)))
    const saved = token ?? book.contacts.find((contact) => contact.id === id)?.token
    return { id, name, kind, channel, plaintext, ...(saved && { token: saved }) }
  }
  check(channel === 'chat' && (kind === 'human' || kind === 'agent'))
  check(plaintext === undefined && token === undefined)
  const id = key(value.id)
  check(id !== importIdentity(book.nsec).pubkey && id !== book.owner)
  return { id, name, kind, channel }
}

/** Apply one change from the paired owner. The result is checked before anything is saved. */
export function changeBook(book: Book | undefined, input: Record<string, unknown>): Book {
  const { op } = input
  if (op === 'enable') {
    only(input, ['op', 'owner', 'name'])
    const owner = key(input.owner)
    const contact: Contact = {
      id: owner,
      name: named(input.name),
      kind: 'human',
      channel: 'chat',
      owner: true,
    }
    if (!book) {
      const { nsec } = createIdentity().identity
      return { nsec, created: Math.floor(Date.now() / 1000), owner, contacts: [contact] }
    }
    // A running Being keeps its owner. Take it offline first to hand it to a new identity.
    check(book.off || book.owner === owner)
    const { off: _, ...rest } = book
    const others = book.contacts.filter((item) => !item.owner && item.id !== owner)
    return { ...rest, owner, contacts: [contact, ...others] }
  }
  if (!book) throw Error('NOT_ENABLED')
  if (op === 'disable') {
    only(input, ['op'])
    return { ...book, off: true }
  }
  if (op === 'rights') {
    only(input, ['op', 'id', 'access'])
    const { access, id } = input
    check(access === 'chat' || access === 'delegate' || access === 'results')
    const contact = book.contacts.find((c) => c.id === id)
    check(contact && !contact.owner)
    return {
      ...book,
      contacts: book.contacts.map((c) => (c === contact ? { ...contact, access } : c)),
    }
  }
  if (op === 'signer') {
    only(input, ['op', 'body', 'id'])
    const { body, id } = input
    check(typeof body === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(body))
    const contact = book.contacts.find((c) => c.id === id)
    check(contact?.channel === 'chat')
    const bodyOwners = { ...book.bodyOwners }
    if (contact.owner) delete bodyOwners[body]
    else bodyOwners[body] = contact.id
    return { ...book, bodyOwners }
  }
  if (op === 'remove') {
    check(!Object.values(book.bodyOwners ?? {}).includes(String(input.id)))
    only(input, ['op', 'id'])
    check(book.contacts.some(({ id, owner }) => id === input.id && !owner))
    return { ...book, contacts: book.contacts.filter(({ id }) => id !== input.id) }
  }
  only(input, ['op', 'contact'])
  check(op === 'save')
  const contact = parseContact(book, input.contact)
  const contacts = [...book.contacts]
  const index = contacts.findIndex(({ id }) => id === contact.id)
  if (index >= 0) contact.access = contacts[index]!.access
  contacts.splice(index < 0 ? contacts.length : index, 1, contact)
  if (index < 0 && contact.channel === 'chat')
    return {
      ...book,
      contacts,
      admitted: { ...book.admitted, [contact.id]: Math.floor(Date.now() / 1000) },
    }
  return { ...book, contacts }
}

/** What the page may see. Keys and credentials stay on the server. */
export function publicBook({ nsec, contacts, off, bodyOwners }: Book) {
  return {
    self: importIdentity(nsec).pubkey,
    bodyOwners,
    contacts: contacts.map(({ token, ...contact }) => ({
      ...contact,
      ...(token && { credential: true }),
    })),
    ...(off && { off }),
  }
}

/** Everything a Being needs to talk. Contacts are read again for every message. */
export function connectOptions(
  books: { load: BookStore['load']; state: ChannelState },
  book: Book,
  relay: string,
  local: () => readonly Person[] = () => [],
  directSend?: (recipient: string) => boolean,
  images?: { owner: string; store: ImageStore },
): ConnectOptions {
  let ready = false
  const identity = importIdentity(book.nsec)
  const contacts = () => {
    const explicit = books.load()!.contacts
    return [
      ...explicit,
      ...local().filter(({ id }) => !explicit.some((contact) => contact.id === id)),
    ]
  }
  const find = (id: string): Contact | undefined => contacts().find((contact) => contact.id === id)
  const outbound = (value: string) => outboundAddress(value, identity.pubkey)
  return {
    self: identity.pubkey,
    relayReady: () => ready,
    owner: book.owner,
    outbound,
    directSend,
    bodyOwners: book.bodyOwners,
    contacts: () => contacts().map(({ token: _, ...person }: Contact) => person),
    channels: [
      contactChannel({
        name: 'chat',
        identity,
        relay,
        kind: (id) => find(id)?.kind,
        admitted: (id) => books.load()!.admitted?.[id] ?? book.created,
        state: books.state,
        readiness: (value) => {
          ready = value
        },
        ...(images && { images }),
      }),
      webChannel({
        name: 'web',
        send: webSend,
        peer(id) {
          const token = find(id)?.token
          return { origin: id, ...(token && { headers: { authorization: 'Bearer ' + token } }) }
        },
      }),
    ],
    sign: (challenge) => signConsent(identity, challenge),
    verify: verifyConsent,
  }
}

/** A known address is sufficient for outgoing routing. It grants no inbound access. */
export function outboundAddress(value: string, self?: string): Person | undefined {
  const encrypted = /^(human|being):([a-f0-9]{64})$/.exec(value)
  if (encrypted) {
    const id = encrypted[2]!
    if (id === self) return
    return { id, name: value, kind: encrypted[1] === 'human' ? 'human' : 'agent', channel: 'chat' }
  }
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || loopback(url.hostname) || url.username || url.password)
    return
  return {
    id: url.href.replace(/\/$/, ''),
    name: value,
    kind: 'agent',
    channel: 'web',
    plaintext: true,
  }
}
