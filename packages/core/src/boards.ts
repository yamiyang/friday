import { emptyBoard, KIND_APP_DATA, parseBoard, type Board } from '@friday/schema'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils.js'
import * as nip44 from 'nostr-tools/nip44'
import { finalizeEvent, verifyEvent, type NostrEvent } from 'nostr-tools/pure'
import type { Identity } from './identity'
import type { RelayPool } from './pool'

const PUBLIC = 'friday.board.v1'

/** Boards of this identity and its contacts. A public board is readable by everyone on the relay.
 *  A session board is encrypted for one contact, and its tag does not reveal the pair. */
export class BoardClient {
  readonly #events = new Map<string, { event: NostrEvent; board: Board }>()
  readonly #keys = new Map<string, Uint8Array>()
  readonly #identity: Identity
  readonly #pool: RelayPool
  readonly #changed: () => void
  #peers = ''
  #subscription?: { close(): void }

  constructor(identity: Identity, pool: RelayPool, changed: () => void) {
    this.#identity = identity
    this.#pool = pool
    this.#changed = changed
  }

  #key(peer: string) {
    let key = this.#keys.get(peer)
    if (!key) this.#keys.set(peer, (key = nip44.getConversationKey(this.#identity.secretKey, peer)))
    return key
  }
  #tag(author: string, peer?: string) {
    if (!peer) return PUBLIC
    return (
      PUBLIC +
      ':' +
      bytesToHex(sha256(concatBytes(this.#key(peer), utf8ToBytes(author)))).slice(0, 32)
    )
  }

  /** Follow these contacts. Their keys become visible to the relay as one list. */
  watch(peers: readonly string[]): void {
    const next = [...peers].sort().join()
    if (this.#subscription && next === this.#peers) return
    this.#peers = next
    this.#subscription?.close()
    const me = this.#identity.pubkey
    const tags = peers.flatMap((peer) => [this.#tag(peer, peer), this.#tag(me, peer)])
    this.#subscription = this.#pool.subscribe(
      [{ kinds: [KIND_APP_DATA], authors: [me, ...peers], '#d': [PUBLIC, ...tags] }],
      { onEvent: (event) => this.#ingest(event, peers) },
    )
  }
  close(): void {
    this.#subscription?.close()
    this.#subscription = undefined
  }

  #ingest(event: NostrEvent, peers: readonly string[]): void {
    const tag = event.tags.find(([name]) => name === 'd')?.[1]
    const me = this.#identity.pubkey
    const candidates = event.pubkey === me ? peers : [event.pubkey]
    const peer = candidates.find((id) => id !== me && this.#tag(event.pubkey, id) === tag)
    if ((tag !== PUBLIC && !peer) || !verifyEvent(event)) return
    const id = event.pubkey + tag
    const old = this.#events.get(id)?.event
    if (old && (old.created_at > event.created_at || old.id === event.id)) return
    let board
    try {
      board = parseBoard(
        JSON.parse(peer ? nip44.decrypt(event.content, this.#key(peer)) : event.content),
      )
    } catch {
      return
    }
    if (!board) return
    this.#events.set(id, { event, board })
    this.#changed()
  }

  /** The public board of an author, or the one that author shows to `peer`, seen from this device. */
  get(author: string, peer?: string): Board {
    return this.#events.get(author + this.#tag(author, peer))?.board ?? emptyBoard()
  }

  async publish(input: Board, peer?: string): Promise<void> {
    const board = parseBoard(input)
    if (!board) throw new Error('Invalid board')
    const me = this.#identity.pubkey
    const tag = this.#tag(me, peer)
    const previous = this.#events.get(me + tag)?.event.created_at ?? 0
    const plain = JSON.stringify(board)
    const event = finalizeEvent(
      {
        kind: KIND_APP_DATA,
        tags: [['d', tag]],
        created_at: Math.max(Math.floor(Date.now() / 1000), previous + 1),
        content: peer ? nip44.encrypt(plain, this.#key(peer)) : plain,
      },
      this.#identity.secretKey,
    )
    const results = await this.#pool.publish(event)
    if (!results.some((result) => result.ok)) throw new Error('Board was not accepted')
    this.#ingest(event, peer ? [peer] : [])
  }
}
