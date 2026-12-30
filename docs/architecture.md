# Architecture

The PWA uses one presentation layer and two distinct transports. The original Friday stylesheet, sidebar, chat header, message markup, Markdown renderer, encrypted draft storage and composer form the interface. The adapters keep Agent data out of the human relay and private messages out of provider requests.

```mermaid
flowchart LR
    UI[Friday conversation view] --> DM[Direct adapter]
    UI --> SDK[Agent HTTP client]
    DM --> IDB[(Browser storage)]
    DM <-->|Encrypted envelopes over WSS| R[Relay]
    R --> DB[(messages.db)]
    SDK --> H[Personal host]
    H --> A[(agent.db)]
    H --> F
    SDK <-->|Authenticated HTTPS stream| GW[Friday gateway]
    GW --> F[Friday Being]
    F --> E[Friday Agent SDK]
    E --> P[Configured model]
    E --> B[Optional scoped LocalBody]
```

## Runtime boundary

The personal host and standalone gateway create conversations with `createBeingSession` from Friday Being. Being computes the Psyche snapshot, selects learned facts, supplies the read-only `introspect` tool and delegates the bounded run to Friday Agent. A separate `extractMemory` operation isolates the optional memory model from the conversation and its grants. The HTTP contract and approval IDs remain owned by Chat. The shared gateway retains state in session memory only.

On personal deployments, a turn stages a journal observation and commits it in the same SQLite savepoint as the transcript. Each commit reloads the latest observations for that owner and Agent so parallel conversations keep each other's updates. A failed save rolls back both writes. A discarded answer cannot count as a delivery. Recent outcomes affect subsequent impressions and fatigue even after changing conversations. The host never sends the numeric projection as model instructions.

## Personal launcher

The desktop entry point starts a loopback-only host with FRIDAY_PERSONAL enabled. This mode cannot be combined with the shared environment gateway. The host marks the served HTML for visual settings. A network-first navigation cache refreshes the launch mode across restarts. The service worker does not cache local configuration or Agent routes.

The client sends a random per-browser bearer credential on same-origin requests. The personal host validates the listener, Host, Origin and credential. It uses the credential to locate and protect a profile in the local Agent database. Each encrypted profile stores an ordered list of up to 21 Agents and an optional provider override. A fresh browser profile starts with Friday. For legacy data, the loader places the former primary profile (or Friday) before the existing entries and preserves their IDs. A saved empty list stays empty. Credentials are never returned by settings APIs. Changing the base URL requires supplying the key again. A separate in-process SDK bridge serves each active Agent. Model changes invalidate all affected bridges, and Agent changes invalidate only the corresponding bridge. A private conversation never enters those histories.

Only the personal launcher can supply an inherited provider to the host. It generates a single-use ticket valid for two minutes and opens a URL with the ticket in the fragment. The PWA removes the fragment and sends the ticket in `X-Friday-Link` on the initial state request. The host stores a hash of the authorized browser credential in `agent-browser` and evicts inherited sessions on a browser transfer. Other profiles cannot use the linked provider. A saved override takes priority over inheritance, and reset persists a disconnected state. Agent edits never serialize the inherited key.

| Personal endpoint | Purpose |
| --- | --- |
| POST /local/v1/state | Fetch provider metadata, current Agents and latest conversation previews |
| POST /local/v1/memory | List or forget learned facts for an owned Agent |
| POST /local/v1/history | List, read or delete one Agent’s conversations without contacting a model |
| POST /local/v1/model | Validate and persist provider settings |
| POST /local/v1/agents | Create, update or delete a single Agent by ID |
| POST /local/v1/reset | Disconnect the provider and leave Agents in place |
| POST /local/v1/inherit | Remove the override and resume the paired Agent provider |
| /local/{Agent ID}/v1/* | Run the Agent protocol below with that Agent's preferences |

The Agent endpoint accepts `{op: "create", agent}`, `{op: "update", agent}` or `{op: "delete", id}`. The host applies one mutation to the latest encrypted list and returns the updated state. Creation requires a fresh UUID. The original `default` ID remains valid for editing, routing and deletion to preserve existing workspaces. The client never resubmits unrelated profiles. Older clients using batch updates must reload the matching web app.

### Personal history

The personal host keeps `agent.db` next to the relay database. The SQLite adapter owns connection setup, schema versioning, foreign keys, WAL and full synchronous commits. One service owns the directory. Request authorization, active work and approval state are process-local. The shared server and standalone gateway do not open this database.

| Table | Purpose |
| --- | --- |
| `owners` | Browser-scoped model override, disconnect flag and provider revision |
| `agents` | Ordered identities, profile settings and capability selections |
| `memories` | Explicit notes keyed by owner and Agent |
| `being_journals` | Up to 128 encrypted completion times, strategies and delivery outcomes per browser and Agent |
| `learned_memories` | A separate encrypted list of learned facts per owner and Agent |
| `conversations` | Session index, initial title, latest prompt preview and ordering |
| `messages` | One timeline entry per user turn with answer text, status and usage |
| `tool_calls` | Completed tool arguments and results, positioned within their turn |
| `summaries` | A bounded projection of completed exchanges for each session |

A SHA-256 digest of the browser credential selects the owner. HKDF derives separate keys for AES-256-GCM payloads and the model context fingerprint. Encrypted records use a random nonce and authenticated labels. Database metadata such as opaque identifiers, ordering, sizes and timestamps remains visible. Inherited provider keys stay outside the database. The first successful migration retains the previous encrypted profile as a separate backup.

History requests require the same loopback origin and browser bearer proof as settings. Use JSON with `agent` and `op`. The `list` operation returns conversation headers, newest first. The `read` operation requires `session` and returns a page of turns in chronological order. Both accept an optional positive integer `before` cursor returned by the previous page. Pages contain at most 20 items. Timeline pages target 2 MiB and keep an individual turn intact. The `delete` operation requires `session`. It returns 409 for a busy conversation and 404 for inaccessible or missing data. Cascading deletes remove results and context along with their parent conversation. Deleting an Agent also removes its notes.

The bridge starts a turn before contacting the provider. Its initial durable state records the user message and an interruption marker. Adjacent text deltas are buffered to filter credential echoes and inline reasoning tags. Completed tool results and the final answer are checkpointed. A crash can lose unflushed text. The final timeline update and context update commit together. A late response cannot overwrite a newer turn or recreate a deleted conversation. Restored tool cards are view-only. Reading history never submits an approval.

The SDK receives plain user and assistant pairs from the context projection. The recent window holds up to 12 pairs within 20,000 serialized UTF-16 units. An extractive summary keeps short aligned excerpts from the first and up to seven more recent displaced exchanges. This deterministic operation needs no extra model call. The SDK can trim the projection further to fit the active prompt budget. Failed and interrupted exchanges, raw tool cards and provider reasoning are excluded. The scope covers the model, credential, Agent settings and capability selections. Changing settings clears the affected projections while preserving the visible timeline. Manual notes and learned facts have separate storage and controls.

### Learning from personal conversations

Only a successfully committed turn can update automatic memory. Input is the current redacted user message. Assistant answers, tool output, reasoning and direct messages never feed extraction. The host filters likely secrets, commands, questions and transient statements before applying Chinese and English rules for stable facts. It keeps up to 24 encrypted facts, replaces facts by category and checks sequence numbers to prevent delayed updates from overwriting newer facts. Being sends recalled facts in a separate untrusted reference fragment. Manual notes have priority. New facts are read at the next turn without invalidating the ongoing model context.

`autoMemory` defaults to true and enables both learning and recall. `modelMemory` defaults to false. When both are enabled, an unrecognized first-person statement that passes the local filters can trigger one background extraction. This request contains one statement and extraction instructions, without conversation context, tools, Agent identity or existing notes. It uses the active provider, has a ten-second time limit and a 256-token output budget, and allows no retries. A candidate must use an allowed category and quote a short verbatim span from the statement. A failed analysis cannot block an answer.

The memory endpoint requires the same bearer proof and origin as history. Requests carry `agent` and `op`. A `list` returns `items` with opaque IDs and display text. A `forget` takes an additional `id`, while `clear` removes all learned items for this Agent. Both return the updated list and cancel pending extraction. Deleting a thread leaves long-term memory in place. Deleting an Agent removes its learned data by foreign key cascade.

### Session and capability boundaries

A browser hash and stable Agent ID select the profile and bridge. Each session owns a distinct SDK scope, conversation history, tool receipts and pending approvals. The system message contains just that identity, explicitly pinned memory, selected skill instructions and authorized tool names. It contains no other profile, body address or provider credential. The desktop launcher pairs one browser even when no CLI profile exists. A browser transfer evicts affected bridges and cancels their in-flight work. A model change evicts every session of the owner. Editing one Agent evicts only its own bridge.

The personal host gives the paired owner a LocalBody per session, with a private workspace per Agent by default. Local and MCP actions share a routing adapter. A tool alias has a fixed delegate and each execution receipt stays with that delegate. The shared server does not load the desktop catalog or inherit these permissions. See the [capability catalog](capabilities.md).

## Privacy and storage

The direct adapter uses the existing Friday client and nostr-tools. It creates [NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md) messages with [NIP-44](https://github.com/nostr-protocol/nips/blob/master/44.md) encryption and separate [NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md) envelopes for sender and recipient. The relay checks [NIP-42](https://github.com/nostr-protocol/nips/blob/master/42.md) authentication before delivering envelopes. Invitations contain public contact data in the URL fragment. The adapter ignores untrusted relay hints.

The relay can observe recipient keys, traffic timing, sizes and network metadata. This protocol does not provide forward secrecy. Recovery material is in localStorage. Contacts and decrypted history are in IndexedDB. Drafts use the original encrypted, versioned records with a separate key per identity and conversation. Protect the browser profile and trust the origin serving the code. A compromised endpoint can read messages and keys. Recovery restores identity and may retrieve retained envelopes, but cannot guarantee recovery of local names, drafts or every historical message. The view pages 50 messages at a time within the most recent 500 per peer.

The remote Agent client holds its gateway token and transcript in page memory. Reloading disconnects. Starting a new conversation allocates another UUID. The gateway retains completed context in memory for up to 30 minutes of inactivity, with a maximum of 16 sessions. Refreshing the browser does not delete provider logs. Tool arguments and outputs can be sensitive. Never paste recovery material into the Agent.

## Agent protocol

Requests use an Authorization bearer token and JSON bodies. The integrated path prefix is /agent. The standalone gateway has no prefix. The browser supplies a random session UUID and the server generates a distinct action UUID per tool call.

| Method and path | Contract |
| --- | --- |
| GET /v1/info | Returns name, model and granted tool names |
| POST /v1/run | Accepts session and message, up to 12,000 UTF-16 code units, and responds with newline-delimited JSON |
| POST /v1/approve | Accepts session, id and boolean allow. A stale or mismatched decision returns 409. |

The event stream carries thinking, optional provider-supplied reasoning text, answer text, tool, approval, result and one terminal done or error event. The view matches tool output by ID and groups adjacent text chunks. It never synthesizes a private reasoning trace. An empty content fragment carries no visible text. The gateway and client ignore it, preserve whitespace and keep reading until the terminal event. If the stream ends without a terminal event, the client keeps partial text and flags the incomplete response. The gateway reports model authentication, rate limits, provider outages, rejected requests, transport failures and malformed responses using fixed error codes. It never forwards upstream error bodies. A stopped or disconnected stream cancels the active request. Cancellation cannot undo a committed write. A turn has a three-minute deadline including approvals.

The initial thinking event marks a request awaiting provider data. The UI displays a wait indicator and shows elapsed time and a stop button after ten seconds. The gateway cancels a model request after 45 seconds of silence. The client has a 60-second idle fallback and a 195-second total limit. Tool execution and approval suspend model idle checks. When an action may have run, the timeline warns about side effects and avoids offering a one-click retry.

Chat enables the SDK's `allowTextStop` compatibility option. With an explicit text stop, a clean close or a one-second grace period for usage can complete a response even when a gateway omits the final SSE sentinel. Partial responses and unterminated tool requests still fail. Closing a response reader cannot hold up an already completed reply.

![Reviewing an explicit tool call](approval.png)

## Direct conversation

The browser can accept an invitation, exchange private messages, reload stored history and send a quoted reply. Local acceptance and relay acceptance are distinct. A pending message can be retried from the outbox, and relay acceptance is not a read receipt.

<img src="private.png" alt="The original Friday phone layout with a private conversation" width="300">
