import type { DatabaseSync } from 'node:sqlite'
import type { ConnectOptions, Person } from 'friday-being/client'
import { webChannel } from 'friday-being/client'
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
  admitted?: Record<string, number>
  off?: true
}
export type BookStore = {
  load(): Book | undefined
  save(book: Book): void
  state: ChannelState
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
): ChannelState {
  return {
    since,
    has: (id) =>
      !!db
        .prepare('SELECT 1 FROM answered WHERE owner=? AND agent=? AND id=?')
        .get(owner, agent, id),
    add: (id) =>
      void db.prepare('INSERT OR IGNORE INTO answered VALUES(?,?,?)').run(owner, agent, id),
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
  if (op === 'remove') {
    only(input, ['op', 'id'])
    check(book.contacts.some(({ id, owner }) => id === input.id && !owner))
    return { ...book, contacts: book.contacts.filter(({ id }) => id !== input.id) }
  }
  only(input, ['op', 'contact'])
  check(op === 'save')
  const contact = parseContact(book, input.contact)
  const contacts = [...book.contacts]
  const index = contacts.findIndex(({ id }) => id === contact.id)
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
export function publicBook({ nsec, contacts, off }: Book) {
  return {
    self: importIdentity(nsec).pubkey,
    contacts: contacts.map(({ token, ...contact }) => ({
      ...contact,
      ...(token && { credential: true }),
    })),
    ...(off && { off }),
  }
}

/** Everything a Being needs to talk. Contacts are read again for every message. */
export function connectOptions(
  books: Pick<BookStore, 'load' | 'state'>,
  book: Book,
  relay: string,
): ConnectOptions {
  const identity = importIdentity(book.nsec)
  const contacts = () => books.load()!.contacts
  const find = (id: string) => contacts().find((contact) => contact.id === id)
  return {
    self: identity.pubkey,
    owner: book.owner,
    contacts: () => contacts().map(({ token: _, ...person }) => person),
    channels: [
      contactChannel({
        name: 'chat',
        identity,
        relay,
        kind: (id) => find(id)?.kind,
        admitted: (id) => books.load()!.admitted?.[id] ?? book.created,
        state: books.state,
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
