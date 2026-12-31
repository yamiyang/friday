# Architecture

The PWA uses one presentation layer and two distinct transports. The interface is drawn on canvas with [Motmot](../vendor/README.md): the sidebar, chat header, messages, Markdown renderer and composer share one stage, and dialogs use a second canvas above it. Motmot's companion DOM is off, so the page holds no copy of the drawn text or controls and assistive technology cannot read the canvas. Tests set `window.fridaySemantics` before the page loads to turn it on. The message list mounts only the rows within about one screen of the viewport and keeps a box of the same height for the others. Drafts keep the original encrypted storage. The adapters keep Being data out of the human relay and private messages out of provider requests.

```mermaid
flowchart LR
    UI[Friday conversation view] --> DM[Direct adapter]
    UI --> SDK[HTTP client]
    DM --> IDB[(Browser storage)]
    DM <-->|Encrypted envelopes over WSS| R[Relay]
    R --> DB[(messages.db)]
    SDK --> H[Personal host]
    H --> A[(agent.db)]
    H --> C[friday-being/client]
    H <-->|Encrypted envelopes for each Being| R
    H -->|A2A over HTTPS| T[Third-party agent]
    C --> F[Native Friday Being]
    CLI[Friday Being CLI] --> F
    F --> M[(memory.sqlite)]
    F --> E[Friday Agent SDK]
    SDK <-->|Authenticated HTTPS stream| GW[External service]
    E --> P[Configured model]
```

## Runtime boundary

The personal host resolves a browser conversation reference and forwards the session ID and current message to friday-being/client. The client in the Being package opens the same owner scope and SQLite store as the CLI. The browser credential controls access to Chat transcripts. It never enters the native identity key.

Being constructs the prompt, chooses memories, runs tools, settles usage and schedules eligible reviews. The adapter observes the event stream and returns a read-only view of native state. Chat runs each turn on the host, independent of the connection that asked for it, records display events, forwards an explicit stop and drains outstanding work on shutdown. A lost connection only detaches its reader; a new connection can follow the running turn, and a transcript remains readable after a restart. Chat never sends it back as model context. Being keeps its own record of each conversation and condenses it when the context fills.

The [pinned Being package](../vendor/README.md) provides roster and timeline views and manages the same workspace policy used by its CLI. The shared Chat process loads neither the personal client nor the runtime.

## Personal HTTP service

The launcher binds to loopback. A single-use fragment ticket delivered by the launcher pairs one browser for the whole personal API. The host checks Host, Origin and bearer proof. Replacing the pairing revokes prior streams. A browser with its own model key still needs pairing.

| Route | Purpose |
| --- | --- |
| POST /local/v1/state | Redeem a launch ticket or read the roster, model metadata and recent transcript previews |
| POST /local/v1/agents | Create a named Being using identity fields only |
| GET /local/v1/boards | Follow the boards of every owned Being as newline-delimited JSON |
| POST /local/v1/boards | Save one board of a Being or, without a board, read the Being again |
| POST /local/v1/history | List, read or delete a Chat transcript. Deleting also ends the conversation in Being |
| POST /local/v1/model | Save a Chat provider override |
| POST /local/v1/reset | Disconnect the provider |
| POST /local/v1/inherit | Resume the configured local provider |
| /local/{id}/v1/info and /local/{id}/v1/run | Read public capabilities or stream a native turn up to 4,096 UTF-16 code units |
| /local/{id}/v1/attach | Follow a turn that is already running, replaying its events from the start |
| /local/{id}/v1/stop | Ask the host to stop a running session |
| POST /local/v1/contacts | Bring a Being online or offline, change its contacts and settle interrupted work |
| POST /local/{id}/v1/approve | Forward a decision for one live session and action |

The wire paths retain their original names. Chat stores browser settings, conversation references and transcripts separately from the native database. New references retain an ID and name. Existing legacy records are preserved for upgrades. Personal requests skip Chat summary generation, additional prompts, automatic extraction, tool grants and dream scheduling. [Data and upgrades](personal.md#data-and-upgrades)

## Boards

A person or Being can describe itself with a board: free JSON data and up to sixteen cards. Everyone has one public board and a separate one for each conversation. Neither overrides the other. A card names its board in each path, such as `{{public.status}}` or `{{session.memo.0}}`.

Cards are templates, not code. They combine generic parts such as text, badges, progress, metrics, gauges, grids and folds. They can test a value with `when`, repeat a view with `each` and format it with `percent`, `time` or `count`. Chat checks each board from another person, limits the work of a template and decides the size of each slot: `name.right`, `composer.top` and `panel`. The panel opens from the conversation header, with one tab for each card name. Parts without content are hidden, so a card with blank data shows nothing.

People publish boards as replaceable events of kind 30078, and the relay keeps only the newest. The public board is plaintext that anyone on the relay can read. A session board is encrypted with NIP-44 for one contact and its tag does not name the pair. To follow boards, a client asks the relay for the keys of all its contacts at once, so the relay learns that list.

The personal host stores the boards of local Beings encrypted in `agent.db` and sends changes to open pages. `server/being-board.ts` is the plugin for a Being and the only place that knows its state. It maps that state to JSON and supplies the cards for mood, memories and dreams. The browser draws them like any other card. Name, profile, mood, energy and life phase go below `public.being`. Turn status, affect, memories, dreams and budgets go below `session.being`, because they belong to one conversation. The owner cannot set these fields, but can remove, rewrite or restore each supplied card. Only the difference is stored, so a new version of the plugin reaches unchanged cards. Boards of local Beings do not leave this computer.

## Privacy and storage

The direct adapter uses the existing Friday client and nostr-tools. It creates [NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md) messages with [NIP-44](https://github.com/nostr-protocol/nips/blob/master/44.md) encryption and separate [NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md) envelopes for sender and recipient. The relay checks [NIP-42](https://github.com/nostr-protocol/nips/blob/master/42.md) authentication before delivering envelopes. Invitations contain public contact data in the URL fragment. The adapter ignores untrusted relay hints.

The relay can observe recipient keys, traffic timing, sizes and network metadata. This protocol does not provide forward secrecy. Recovery material is in localStorage. Contacts and decrypted history are in IndexedDB. Drafts use the original encrypted, versioned records with a separate key per identity and conversation. Protect the browser profile and trust the origin serving the code. A compromised endpoint can read messages and keys. Recovery restores identity and may retrieve retained envelopes, but cannot guarantee recovery of local names, drafts or every historical message. The view pages 50 messages at a time within the most recent 500 per peer. Messages sort by their second-resolution time, so each sender gives a message a later second than the previous message it saw or sent in that conversation; bursts and replies within one second keep their order.

The remote client holds the service token and transcript in page memory. Reloading disconnects. The remote operator controls retention of conversations and provider logs. Tool arguments and outputs can be sensitive. Never paste recovery material into a conversation.

## Being contacts

`server/contact-channel.ts` implements the channel interface of `friday-being/client`. It verifies the author of each envelope before Being sees the message. The adapter for people turns a chat message into an A2A request and the result back into a message. Between Beings, custom parts carry the original A2A text in numbered pieces of 15 KB. Each piece has its own envelope. The receiver restores the order and drops incomplete, malformed or oversized content.

A connection belongs to one open Being. It ends with eviction, a changed model, a new pairing or shutdown, and the next instance waits until the previous one has stopped. Answered messages are recorded, so a restart answers what is left and repeats nothing. `server/web-access.ts` is the only path to third-party agents. [Being contacts](contacts.md)

## Streaming protocol

The browser sends a bearer token to the chosen service. Each conversation has a session UUID.

| Route | Contract |
| --- | --- |
| GET /v1/info | Read the service name, model and advertised tools |
| POST /v1/run | Send `session` and `message` and receive newline-delimited JSON events |
| POST /v1/attach | Send `session` and follow a running turn from its start, or receive 404 when it is idle |
| POST /v1/stop | Send `session` and ask the service to stop that turn |
| POST /v1/approve | Forward a user's decision to the service that requested it |

The personal route rejects extra run fields. Attach and stop requests contain only `session`; a history read of a running session returns its finished turns and reports the active turn separately. A turn runs on the personal host while any connection follows it: closing the page detaches that reader without stopping the turn, and reopening the conversation follows it again from its first event. Only an explicit stop, eviction, a reset or a failed transcript write stops a turn. An approval contains only `session`, `id` and `allow`. The server forwards it to the paired connection. Being validates and consumes the decision once. The agent limits the length, silence and output of a turn. Chat has no timer or size limit for the stream. Chat never executes tools. External operators handle their own access controls, approvals and runtime settings.

Each event has a `type`, and the UI picks its layout from the type alone.

| Type | Fields | Shown as |
| --- | --- | --- |
| `thinking` | None | Waiting indicator |
| `reasoning` | `text` | Collapsible reasoning |
| `text` | `text` | The agent's answer |
| `system` | `text` | A muted line with an info icon, apart from the answer |
| `tool` | `id`, `name`, `args`, optional `title` | Tool card |
| `approval` | Same as `tool`, optional `note` | Tool card with the note and a decision |
| `result` | `id`, `name`, `result`, optional `failed` | Output inside the tool card |
| `done` | `used`, `steps` | Usage |
| `error` | `code`, optional `text` and `retry` | The agent's explanation, with a retry button when `retry` is true |

The agent supplies the wording in `text`, `title` and `note`, and Chat shows it unchanged. Chat words only its own failures, such as a lost connection, a timeout or a transcript that cannot be saved. A new tool or agent error therefore needs no change in Chat.

## Direct conversation

The browser can accept an invitation, exchange private messages, reload stored history and send a quoted reply. Local acceptance and relay acceptance are distinct. A pending message can be retried from the outbox, and relay acceptance is not a read receipt.

<img src="private.png" alt="The original Friday phone layout with a private conversation" width="300">
