# Architecture

The PWA uses one presentation layer and two distinct transports. A single Muser Canvas presents the workspace, conversations and settings. The adapters keep Being data out of the human relay and private messages out of provider requests.

```mermaid
flowchart LR
    UI[Muser Canvas] --> DM[Direct adapter]
    UI --> SDK[HTTP client]
    DM --> IDB[(Browser storage)]
    DM <-->|Encrypted envelopes over WSS| R[Relay]
    R --> DB[(messages.db)]
    SDK --> H[Personal host]
    H --> A[(agent.db)]
    H --> C[friday-being/client]
    C --> F[Native Friday Being]
    CLI[Friday Being CLI] --> F
    F --> M[(memory.sqlite)]
    F --> E[Friday Agent SDK]
    SDK <-->|Authenticated HTTPS stream| GW[External service]
    E --> P[Configured model]
```

## Presentation

One [Muser stage](../apps/pwa/src/canvas/root.ts) owns the visible canvas. The React [host](../apps/pwa/src/canvas/reconciler.ts) preserves keyed components, hooks and refs. It commits a tree of in-memory instances. JSX tags describe paint and interaction semantics. The production entry point never mounts a React DOM root.

1. [Scenes](../apps/pwa/src/muser/scene.ts) update component state. Commits, input, image decoding and viewport changes request a frame.
2. The stage reads the viewport, pixel ratio and theme. [Layout](../apps/pwa/src/canvas/layout.ts) measures text, wraps graphemes, resolves scroll anchors and positions panels with the [Friday theme](../apps/pwa/src/canvas/theme.ts).
3. The Muser RootRenderer [paints](../apps/pwa/src/canvas/paint.ts) the frame and records clipped hit regions in drawing order. Icons use paths. The [invitation renderer](../apps/pwa/src/muser/invite.ts) supplies an offscreen QR bitmap.
4. [Input](../apps/pwa/src/canvas/input.ts) resolves pointer hits from front to back and routes keyboard, touch and wheel events to the component callbacks. A single transparent textarea is attached during text editing for IME, clipboard and virtual keyboard support. The stage draws the glyphs, caret and selection.

| Scene | Local state |
| --- | --- |
| Workspace and sidebar | Selection, invitations, open dialogs and search |
| Conversation and tool cards | Visible history, reply targets, contact requests and pending approval choices |
| Being inspector and history | Selected tab, deletion confirmation and error feedback |
| Settings | Active form, fields and save status |

The canvas has an application label and keyboard navigation. It does not expose each painted control to screen readers. Selection by dragging is local to a text block. Browser find-in-page cannot search painted text. The conversation search field remains available.

Effects, encrypted draft revisions, network subscriptions and storage stay outside scene state. Approval cards send decisions to the existing API. Only Being evaluates execution permissions.

## Runtime boundary

The personal host resolves a browser conversation reference and forwards the session ID and current message to friday-being/client. The client in the Being package opens the same owner scope and SQLite store as the CLI. The browser credential controls access to Chat transcripts. It never enters the native identity key.

Being constructs the prompt, chooses memories, runs tools, settles usage and schedules eligible reviews. The adapter observes the event stream and returns a read-only view of native state. Chat records display events, forwards cancellation and drains outstanding work on shutdown. A transcript remains readable after a restart. Chat never sends it back as model context.

The [pinned Being package](../vendor/README.md) provides roster and timeline views and manages the same workspace policy used by its CLI. The shared Chat process loads neither the personal client nor the runtime.

## Personal HTTP service

The launcher binds to loopback. A single-use fragment ticket delivered by the launcher pairs one browser for the whole personal API. The host checks Host, Origin and bearer proof. Replacing the pairing revokes prior streams. A browser with its own model key still needs pairing.

| Route | Purpose |
| --- | --- |
| POST /local/v1/state | Redeem a launch ticket or read the roster, model metadata and recent transcript previews |
| POST /local/v1/agents | Create a named Being using identity fields only |
| POST /local/v1/being | Inspect an owned Being with the read-only inspect operation |
| POST /local/v1/history | List, read or delete a Chat transcript |
| POST /local/v1/model | Save a Chat provider override |
| POST /local/v1/reset | Disconnect the provider |
| POST /local/v1/inherit | Resume the configured local provider |
| /local/{id}/v1/info and /local/{id}/v1/run | Read public capabilities or stream a native turn up to 4,096 UTF-16 code units |
| POST /local/{id}/v1/approve | Forward a decision for one live session and action |

The wire paths retain their original names. Chat stores browser settings, conversation references and transcripts separately from the native database. New references retain an ID and name. Existing legacy records are preserved for upgrades. Personal requests skip Chat summary generation, additional prompts, automatic extraction, tool grants and dream scheduling. [Data and upgrades](personal.md#data-and-upgrades)

## Privacy and storage

The direct adapter uses the existing Friday client and nostr-tools. It creates [NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md) messages with [NIP-44](https://github.com/nostr-protocol/nips/blob/master/44.md) encryption and separate [NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md) envelopes for sender and recipient. The relay checks [NIP-42](https://github.com/nostr-protocol/nips/blob/master/42.md) authentication before delivering envelopes. Invitations contain public contact data in the URL fragment. The adapter ignores untrusted relay hints.

The relay can observe recipient keys, traffic timing, sizes and network metadata. This protocol does not provide forward secrecy. Recovery material is in localStorage. Contacts and decrypted history are in IndexedDB. Drafts use the original encrypted, versioned records with a separate key per identity and conversation. Protect the browser profile and trust the origin serving the code. A compromised endpoint can read messages and keys. Recovery restores identity and may retrieve retained envelopes, but cannot guarantee recovery of local names, drafts or every historical message. The view pages 50 messages at a time within the most recent 500 per peer.

The remote client holds the service token and transcript in page memory. Reloading disconnects. The remote operator controls retention of conversations and provider logs. Tool arguments and outputs can be sensitive. Never paste recovery material into a conversation.

## Streaming protocol

The browser sends a bearer token to the chosen service. Each conversation has a session UUID.

| Route | Contract |
| --- | --- |
| GET /v1/info | Read the service name, model and advertised tools |
| POST /v1/run | Send `session` and `message` and receive newline-delimited JSON events |
| POST /v1/approve | Forward a user's decision to the service that requested it |

The personal route rejects extra run fields. An approval contains only `session`, `id` and `allow`. The server forwards it to the paired connection. Being validates and consumes the decision once. Human review suspends the stream idle timer while the overall turn deadline remains in force. The UI renders text, tool activity, results and terminal events. Chat never executes tools. External operators handle their own access controls, approvals and runtime settings.

## Direct conversation

The browser can accept an invitation, exchange private messages, reload stored history and send a quoted reply. Local acceptance and relay acceptance are distinct. A pending message can be retried from the outbox, and relay acceptance is not a read receipt.

<img src="private.png" alt="The original Friday phone layout with a private conversation" width="300">
