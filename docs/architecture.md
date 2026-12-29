# Architecture

The PWA uses one presentation layer and two distinct transports. The original Friday stylesheet, sidebar, chat header, message markup, Markdown renderer, encrypted draft storage and composer form the interface. The adapters keep Agent data out of the human relay and private messages out of provider requests.

```mermaid
flowchart LR
    UI[Friday conversation view] --> DM[Direct adapter]
    UI --> SDK[Agent HTTP client]
    DM --> IDB[(Browser storage)]
    DM <-->|Encrypted envelopes over WSS| R[Relay]
    R --> DB[(SQLite)]
    SDK <-->|Authenticated HTTPS stream| GW[Friday gateway]
    GW --> F[Friday SDK]
    F --> P[Configured model]
    F --> B[Optional scoped LocalBody]
```

## Privacy and storage

The direct adapter uses the existing Friday client and nostr-tools. It creates [NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md) messages with [NIP-44](https://github.com/nostr-protocol/nips/blob/master/44.md) encryption and separate [NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md) envelopes for sender and recipient. The relay checks [NIP-42](https://github.com/nostr-protocol/nips/blob/master/42.md) authentication before delivering envelopes. Invitations contain public contact data in the URL fragment. The adapter ignores untrusted relay hints.

The relay can observe recipient keys, traffic timing, sizes and network metadata. This protocol does not provide forward secrecy. Recovery material is in localStorage. Contacts and decrypted history are in IndexedDB. Drafts use the original encrypted, versioned records with a separate key per identity and conversation. Protect the browser profile and trust the origin serving the code. A compromised endpoint can read messages and keys. Recovery restores identity and may retrieve retained envelopes, but cannot guarantee recovery of local names, drafts or every historical message. The view pages 50 messages at a time within the most recent 500 per peer.

The Agent client holds its token and transcript in page memory. Reloading disconnects. Starting a new conversation allocates another UUID. The gateway retains completed context in memory for up to 30 minutes of inactivity, with a maximum of 16 sessions. Refreshing the browser does not delete provider logs. Tool arguments and outputs can be sensitive. Never paste recovery material into the Agent.

## Agent protocol

Requests use an Authorization bearer token and JSON bodies. The integrated path prefix is /agent. The standalone gateway has no prefix. The browser supplies a random session UUID and the server generates a distinct action UUID per tool call.

| Method and path | Contract |
| --- | --- |
| GET /v1/info | Returns name, model and granted tool names |
| POST /v1/run | Accepts session and message, up to 12,000 UTF-16 code units, and responds with newline-delimited JSON |
| POST /v1/approve | Accepts session, id and boolean allow. A stale or mismatched decision returns 409. |

The event stream carries thinking, optional provider-supplied reasoning text, answer text, tool, approval, result and one terminal done or error event. The view matches tool output by ID and groups adjacent text chunks. It never synthesizes a private reasoning trace. A stopped or disconnected stream cancels the active request. Cancellation cannot undo a committed write. A turn has a three-minute deadline including approvals.

![Reviewing an explicit tool call](approval.png)

## Direct conversation

The browser can accept an invitation, exchange private messages, reload stored history and send a quoted reply. Local acceptance and relay acceptance are distinct. A pending message can be retried from the outbox, and relay acceptance is not a read receipt.

<img src="private.png" alt="The original Friday phone layout with a private conversation" width="300">
