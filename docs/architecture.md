# Architecture

The PWA uses one presentation layer and two distinct transports. The interface is drawn on canvas with [Kinyo](../vendor/README.md): the sidebar, chat header, messages, Markdown renderer and composer share one stage, and dialogs use a second canvas above it. Kinyo's companion DOM is off, so the page holds no copy of the drawn text or controls and assistive technology cannot read the canvas. Tests set `window.fridaySemantics` before the page loads to turn it on. The message list mounts only the rows within about one screen of the viewport and keeps a box of the same height for the others. Drafts keep the original encrypted storage. The adapters keep Being data out of the human relay and private messages out of provider requests.

```mermaid
flowchart LR
    UI[Friday conversation view] --> DM[Direct adapter]
    UI --> SDK[HTTP client]
    DM --> IDB[(Browser storage)]
    DM <-->|Encrypted envelopes over WSS| R[Relay]
    R --> DB[(messages.db)]
    SDK --> H[Personal host]
    H --> A[(agent.db)]
    H --> C[@kinyo/being/client]
    F <-->|Channel plugin| B[Background mailbox]
    B <-->|Encrypted envelopes| R
    B -->|A2A over HTTPS| T[Third-party agent]
    C --> F[Native Friday Being]
    CLI[Friday Being CLI] --> F
    F --> M[(memory.sqlite)]
    F --> E[Friday Harness SDK]
    SDK <-->|Authenticated HTTPS stream| GW[External service]
    E --> P[Configured model]
```

## Runtime boundary

The personal host resolves a browser conversation reference and forwards the session ID and current message to @kinyo/being/client. The client in the Being package opens the same owner scope and SQLite store as the CLI. The browser credential controls access to Chat transcripts. It never enters the native identity key.

Being constructs the prompt, chooses memories, runs tools, settles usage and schedules eligible reviews. The adapter observes the event stream and returns a read-only view of native state. The personal server submits the owner intent once with a stable request ID. Being records the turn and runs it independently of the reader. Chat stores the transcript and forwards explicit approval or cancellation. After a server restart the host can reattach to a pending turn or read its final outcome. Being manages the model context independently of the Chat transcript.

The [pinned Being package](../vendor/README.md) provides roster and timeline views and manages the same workspace policy used by its CLI. The shared Chat process loads neither the personal client nor the runtime.

## Mailbox lifetime

The packaged desktop launcher asks the native runtime for a loopback relay unless a shared relay is configured. It publishes the chosen endpoint in the page metadata. An unlocked browser profile registers enabled channels through an OS-account socket. The native runtime serializes channel changes, shares the execution lane with owner turns and retires replaced connections before attaching new ones. Closing the HTTP host leaves the channels running. A different paired device sends a replacement roster.

The adapter uses the existing encrypted mailbox and signed approvals. The persistent answered index belongs to the browser and Being pair. The runtime journal receives no channel key or browser token. See [Being contacts](contacts.md) for shutdown, cost and reconnection behavior.

## Personal HTTP service

The launcher binds to loopback. A single-use fragment ticket delivered by the launcher pairs one browser for the whole personal API. The host checks Host, Origin and bearer proof. Replacing the pairing revokes prior streams. Every browser still needs pairing.

| Route | Purpose |
| --- | --- |
| POST /local/v1/state | Redeem a launch ticket or read the roster, Being-reported model names and recent transcript previews |
| POST /local/v1/agents | Create a named Being using identity fields only |
| GET /local/v1/boards | Follow the boards of every owned Being as newline-delimited JSON |
| POST /local/v1/boards | Save one board of a Being or, without a board, read the Being again |
| POST /local/v1/history | List, read or delete a Chat transcript. Deleting also ends the conversation in Being |
| POST /local/v1/plugins/<id> | Forward a paired request to a personal plugin; `model` manages the default profile, subscription accounts and per-Being selections |
| /local/{id}/v1/info and /local/{id}/v1/run | Read public capabilities or stream a native turn up to 4,096 UTF-16 code units |
| /local/{id}/v1/attach | Follow a running reply from its current draft and pending control |
| POST /local/v1/trace | Fetch a page of execution details for a paired user's turn |
| /local/{id}/v1/stop | Ask the host to stop a running session |
| POST /local/v1/contacts | Bring a Being online or offline, change its contacts and settle interrupted work |
| POST /local/{id}/v1/approve | Forward a decision for one live session and action |

Chat core carries no model logic. Model settings are a plugin: `server/plugins/model.ts` handles the paired endpoint through Being's plan and model-profile API, and `apps/pwa/src/settings/plugins/model.tsx` registers the **模型** screen and the per-Being subscription section. The server keeps only generic plugin forwarding in `server/plugins/`, and the PWA renders registered `SettingsPlugin` slots in `apps/pwa/src/settings/plugins/index.ts`.

Chat stores browser settings, conversation references and messages separately from the native database. `chat_sessions` and `chat_messages` are a new history format. Older turn records are not migrated, read or deleted. [Data and upgrades](personal.md#data-and-upgrades)

## Boards

A person or Being can describe itself with a board: free JSON data and up to sixteen cards. Everyone has one public board and a separate one for each conversation. Neither overrides the other. A card names its board in each path, such as `{{public.status}}` or `{{session.memo.0}}`.

Cards are templates, not code. They combine generic parts such as text, badges, progress, metrics, gauges, grids and folds. They can test a value with `when`, repeat a view with `each` and format it with `percent`, `time` or `count`. Chat checks each board from another person, limits the work of a template and decides the size of each slot: `name.right`, `composer.top` and `panel`. The panel opens from the conversation header, with one tab for each card name. Parts without content are hidden, so a card with blank data shows nothing. A public emoji status is a `name.right` card, created from the built-in 状态 template with its `status` field in the public board; it appears beside the owner's name in contact lists and conversation headers.

People publish boards as replaceable events of kind 30078, and the relay keeps only the newest. The public board is plaintext that anyone on the relay can read. A session board is encrypted with NIP-44 for one contact and its tag does not name the pair. To follow boards, a client asks the relay for the keys of all its contacts at once, so the relay learns that list.

The personal host stores the boards of local Beings encrypted in `agent.db` and sends changes to open pages. `server/cards/being.ts` maps Being state to JSON. `server/cards/catalog.ts` supplies separate cards for mood, memories and dreams. The browser draws them like any other card. Name, profile, mood (`mood` and its emoji `moodEmoji`), energy and life phase go below `public.being`. Turn status, affect, memories, dreams and budgets go below `session.being`, because they belong to one conversation. The owner cannot set these fields, but can remove, rewrite or restore each supplied card. Only the difference is stored, so a new version of the plugin reaches unchanged cards. Boards of local Beings do not leave this computer.

## Privacy and storage

The direct adapter uses the existing Friday client and nostr-tools. It creates [NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md) messages with [NIP-44](https://github.com/nostr-protocol/nips/blob/master/44.md) encryption and separate [NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md) envelopes for sender and recipient. The relay checks [NIP-42](https://github.com/nostr-protocol/nips/blob/master/42.md) authentication before delivering envelopes. Invitations contain public contact data in the URL fragment. The adapter ignores untrusted relay hints.

The relay can observe recipient keys, traffic timing, sizes and network metadata. This protocol does not provide forward secrecy. Recovery material is in localStorage. Contacts and decrypted history are in IndexedDB. Drafts use the original encrypted, versioned records with a separate key per identity and conversation. Protect the browser profile and trust the origin serving the code. A compromised endpoint can read messages and keys. Recovery restores identity and may retrieve retained envelopes, but cannot guarantee recovery of local names, drafts or every historical message. The view pages 50 messages at a time within the most recent 500 per peer. Messages sort by their second-resolution time, so each sender gives a message a later second than the previous message it saw or sent in that conversation; bursts and replies within one second keep their order.

The remote client holds the service token and transcript in page memory. Reloading disconnects. The remote operator controls retention of conversations and provider logs. Tool arguments and outputs can be sensitive. Never paste recovery material into a conversation.

## Being contacts

`server/contact-channel.ts` implements the channel interface of `@kinyo/being/client`. It verifies the author of each envelope before Being sees the message. The adapter for people turns a chat message into an A2A request and the result back into a message. Between Beings, custom parts carry the original A2A text in numbered pieces of 15 KB. Each piece has its own envelope. The receiver restores the order and drops incomplete, malformed or oversized content.

A connection belongs to one open Being. It ends with eviction, changed Being settings or model profile, a new pairing or shutdown, and the next instance waits until the previous one has stopped. Answered messages are recorded, so a restart answers what is left and repeats nothing. `server/web-access.ts` is the only path to third-party agents. [Being contacts](contacts.md)

## Streaming protocol

The browser sends a bearer token to the chosen service. Each conversation has a session UUID.

| Route | Contract |
| --- | --- |
| GET /v1/info | Read the service name, model and advertised tools |
| POST /v1/run | Send `session` and `message` and receive newline-delimited JSON events |
| POST /v1/attach | Send `session` and follow a running turn from its current draft, or receive 404 when it is idle |
| POST /v1/stop | Send `session` and ask the service to stop that turn |
| POST /v1/approve | Forward a user's decision to the service that requested it |

Personal history returns `messages` and optional `active` identifiers. A `start` frame binds two independent messages to a shared `turnId`. `text` appends to the draft, `reset` clears it and `done.output` replaces it with the definitive answer. `error` carries the terminal status and optional recovery action. An `approval` is a live control, not a plugin. Losing the page only detaches its reader. Reattaching returns the same IDs, current draft and pending approval, never the tool log. Remote gateways can still send their own event protocol; it is not a history format.

`apps/pwa/src/conversation` supplies message context to the host. `cards/host` renders templates and isolates message extensions; `cards/catalog.ts` registers trusted components from `cards/plugins/<id>/`. Each component declares its slot (`message.before`, `message.active`, `message.header` or `message.after`). Header actions sit beside the message timestamp. Public board JSON can disable installed IDs but cannot supply code. Private contacts cannot install local message actions. `controls/` owns decisions even with no plugins. The server catalog supplies declarative board templates from `server/cards/plugins/<id>/`.

The Agent Host stores observable events separately from the transcript and native context. `POST /local/v1/trace` requires a paired owner and `{agent,session,turnId,after}`. Reconnecting uses the original turn ID. Only the history card queries trace pages, on demand. The live projection keeps up to five recent tools and a 2,000-character tail, coalesces deltas for 200 ms and clears on termination.

The agent supplies the wording in `text`, `title` and `note`, and Chat shows it unchanged. Chat words only its own failures, such as a lost connection, a timeout or a transcript that cannot be saved. A new tool or agent error therefore needs no change in Chat.

## Direct conversation

The browser can accept an invitation, exchange private messages, reload stored history and send a quoted reply. Local acceptance and relay acceptance are distinct. A pending message can be retried from the outbox, and relay acceptance is not a read receipt.

<img src="private.png" alt="The original Friday phone layout with a private conversation" width="300">
