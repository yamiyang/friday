# Friday Chat on your computer

Friday Chat is a messenger and a visual client for [Friday Being](https://github.com/yamiyang/friday-being). The personal package bundles the native runtime. Installing the CLI separately is optional.

## Start the personal edition

Use Node.js 22.18 or later. For the [npm preview](releasing.md), run `npm install -g friday-chat@next` or `npm install -g @kinyo/chat@next`. Both expose `friday-chat`. If you also use the Being CLI, install it under the same Node prefix so it can find Chat’s channel plugin.

For offline installation, use the extracted personal build artifact.

```sh
npm install --global --offline --ignore-scripts ./friday-chat.tgz
friday-chat
```

The server binds to loopback on port 8080. Use `friday-chat --port 8081` to choose another port. The Mac package also includes a double-click launcher.

The launcher pairs one browser with your local account. With `--no-open`, open the private link printed in the terminal within two minutes. Keep it secret. Pairing a different browser transfers access to **all local Beings and their private memories**. Chat transcripts stay tied to the browser credential. A new browser cannot recover the previous browser's transcripts from a Being's name.

## Shared workspace

Start `friday-chat` inside a trusted project. The personal CLI and Chat share [Being’s default permissions](capabilities.md). Regular edits persist and tool results may reach your provider. The Mac double-click launcher starts in its own folder. A terminal command can access files outside the project.

```sh
FRIDAY_LOCAL_EXEC=0 friday-chat
FRIDAY_BEING_BODY=none friday-chat
```

The first command keeps file tools and disables the terminal. The second disables workspace tools while preserving Being’s memory and introspection. Pair only a browser you trust to use these capabilities.

### Choose an access mode

Open a conversation with a Being and select **Being 设置** (the gear icon). **Body 权限** in its profile lists every Body that Being can use. A Body is a place to work, such as this computer, a container or another host. Expand one to change its mode.

| Mode     | Behavior                                                                   |
| -------- | -------------------------------------------------------------------------- |
| 不授权   | The Being cannot use this Body. Default for every Body except `local`      |
| 共享     | Default for `local`. Sensitive actions need approval                       |
| 完全授权 | File changes and terminal commands run without approval                    |
| 租借     | Every action needs approval until the lease ends, from one hour to 30 days |

The list starts with `local`, `docker` and `remote`. Add hosts and containers with Friday Harness, then reopen the profile:

```sh
friday body add build --ssh dev@build-box
```

Every Being and every Body has its own mode. Changing one never affects another or Friday Harness itself. When a Being holds several Bodies, it names one for each action, and that Body's mode decides whether you are asked. Files outside `local` are temporary. Their terminal stays off unless you start Chat with `FRIDAY_BODY_EXEC=1`.

Friday Harness saves, expires and enforces the transfers in `~/.friday/`, and Chat only calls that interface. A transfer belongs to one exact destination, so reusing a name for another host starts at 不授权. `friday-being` uses the same settings, and `friday body mode --being NAME --body NAME` reads or changes them. A new mode applies from the next message, which starts a fresh context window. Long-term memory stays. When a lease ends, the Being keeps talking without that Body until you choose again. The two startup variables still take precedence.

## Reuse Friday Harness

Friday Being resolves the default model; Chat does not store a model or API key. The order is the owner's saved model profile (`~/.friday/being/model.json`, written from the **模型** tab), then the OpenAI-compatible provider in `~/.friday/config.json` (including model, endpoint, stream mode, token parameter and timeout, with the variable named by `apiKeyEnv`), then `FRIDAY_MODEL`, `FRIDAY_BASE_URL` and `FRIDAY_API_KEY`. On macOS, a matching Being Keychain reference is used when the variable is absent. Open the **模型** tab to save a base URL, API key and model, or clear the saved profile. Only use a provider you trust with the conversation and any recalled content. Clearing the profile does not change the CLI configuration.

## Use a subscription plan

Open the **模型** tab in settings and select **Continue with ChatGPT** (the built-in ChatGPT provider; other registered providers appear in the same section) to open the OpenAI authorization page. Then open a saved Being's settings and use **订阅账号** to choose an account and model for that Being. The choice belongs to one Being and is stored in `~/.friday/being/plans.sqlite`, so `friday-being` and Chat share the same accounts and selection.

The plan powers direct conversations you start. Being keeps the credential and enforces the provider's request budget; a turn that exceeds it reports a budget error instead of switching provider. **恢复默认模型** removes the plan selection for that Being, and **断开账号** removes the stored account. Only connect a plan you trust with the conversation and any recalled content. [Friday Being CLI guide](https://github.com/yamiyang/friday-being/blob/main/docs/cli.md#connect-a-subscription-plan)

## One Being across two clients

Create a Being from the new chat menu or choose an existing one. Its exact name selects the CLI identity under the same operating system account. For a Being named River, these commands use the same private store as Chat.

```sh
FRIDAY_BEING_NAME=River friday-being memory
FRIDAY_BEING_NAME=River friday-being status
FRIDAY_BEING_NAME=River friday-being
```

Refresh the page to discover Beings created in the terminal. Existing identities are read-only in Chat. Friday is the initial entry. Each name has its own long-term memories, Psyche, sleep events and budget. A new thread starts a new conversation.

Try asking River to remember a travel preference. Look for `memory.remember` and its result under **查看执行过程**. Start a new conversation and ask about that preference. Being selects directory entries and the model can request details with `memory.read`. A model may decide to skip a tool. [Native capabilities](capabilities.md)

## Long conversations

A local Being's composer shows the configured model, the Being's current reasoning effort, and its Body grants. Select **Body 权限** to open that Being's settings. The context ring shows how much of the available history space the last fitted model request used, measured in UTF-16 units. A session with no measurement shows a dash. The paired browser reads these values directly from the local host.

Being saves each conversation, so you can continue it after a restart or a model change. Once history uses 60 percent of its available space, Being prepares a summary in the background. It aims to leave about 70 percent free for new work, keeping the current request and the latest tool result. At 85 percent it can wait for an unfinished summary. Only foreground compaction emits a notice. The host records this notice separately from the reply. Chat never sends its display history back as model context.

The setting `FRIDAY_BEING_CONTEXT` limits the context in UTF-16 units, not tokens. The default is 96,000. Lower it before launch if your model has a small window. If one message and its required background still cannot fit, Being says so. Shorten the message or start a new conversation.

Being sets the turn deadline. A tool error can go back to the model for the next decision. Friday Harness applies the provider timeout and can retry an explicit HTTP 429 or 503 before output starts. Three attempts share one deadline. A disconnect or partial response ends that inference. Chat never manufactures a second user message. Check completed operations before choosing to send a new message.

The personal server starts or joins the local Being runtime. Closing the page detaches the reader. Restarting Chat can leave a task running in Being. Reopen the original conversation to attach to the same turn. Press Stop to request cancellation. The CLI command `friday-being turns` lists recent IDs and `friday-being inspect SESSION ID` reads the outcome. If a dispatch lacks a receipt, check the destination and use `friday-being resolve SESSION ID "verified outcome"` to record your finding. [Runtime guide](https://github.com/yamiyang/friday-being/blob/main/docs/runtime.md)

## Inspect a Being

Open **主页** (the pulse icon) beside the conversation title. Refresh to read the current state without a model request. Each tab is a card of the Being plugin. Open **卡片** to remove, rewrite or restore it.

- **State** shows affect dimensions, target reasoning effort, dream pressure, interaction outcomes, reward signals, strategies, balances and the Critic budget.
- **Memory** shows up to twelve entries from the current owner directory. The visible directory can change with the query.
- **Dreams** shows up to fifty sleep and background dream events and the current associations. Being records sleep for the individual. It does not attach each event to a Chat thread or save a historical graph for every sleep.

Being runs the lifecycle clock. Chat subscribes to the same runtime as the terminal. The native Critic can review eligible turns asynchronously using its own budget. The CLI and Chat draw from the same Being balances. Launch Chat with the same `FRIDAY_BEING_*` environment options as the CLI when using custom settings.

## Organization

Open **组织架构** from the sidebar to add people and Beings and edit their reporting relationships. [Organization directory](organization.md)

## Contacts

The paired profile prepares each Being’s messaging address automatically. Open **Being 联系人** to manage invitations and contacts. After a runtime restart, reopen the paired profile unless the Being has enrolled for unattended restoration. [Being contacts](contacts.md)

## Delete a Being

Open **Being 设置** (the gear icon) on a Being, select **删除 Being**, and confirm the warning. Deletion is owner-only and irreversible. The last remaining local Being cannot be deleted.

The same operation is available to the paired browser as `DELETE /local/v1/being/:name` (also `/local/v1/agents/:id`). Chat first stops and evicts that Being's local bridge, then calls Being's delete API (`library().delete(name)` in Friday Being alpha.27 or newer, which forwards to the online runtime or cleans the Being databases when it is offline). Chat then removes the Being's rows from `agent.db`: the agent profile, contact book, deliveries, answered records and references in other contact books, organization member entry, group memberships, archived A2A markers, boards, transcripts, images and execution traces. The Being side removes its identity, sessions, memories, memos, lifecycle and runtime records.

Deleting a Being keeps its groups and group history; it is only removed from the member list. Its direct reports in the organization chart move to the deleted Being's manager (or the owner root), never to a deleted parent. Other Beings and their data stay intact.

Errors are explicit: `FORBIDDEN` when the caller is not the paired owner, `NOT_FOUND` for an unknown Being, `LAST_BEING` when only one local Being remains, `BEING_DELETE_FAILED` when Being could not be deleted (Chat data is left untouched), and `CLEANUP_FAILED` when Being was deleted but Chat cleanup failed. Retrying after a native `NOT_FOUND` is safe: Chat treats the Being as already deleted and finishes cleanup. A successful response includes the Being deletion summary and the Chat cleanup counts.

## Data and upgrades

| Location                        | Contents                                                                 |
| ------------------------------- | ------------------------------------------------------------------------ |
| `~/.friday/being/runtime.sqlite` | Owner turn IDs, input fingerprints, tool receipt states and final replies |
| `~/.friday/being/memory.sqlite` | Native identity, memories, conversations, lifecycle, Psyche and accounts |
| `~/.friday/being/plans.sqlite`   | Subscription accounts, credentials and per-Being selections |
| `~/.friday/being/model.json`     | Saved default OpenAI-compatible model profile (owner only) |
| `~/.friday-chat/agent.db`       | Browser-scoped settings, Being keys and contacts, encrypted transcripts  |
| `~/.friday-chat/messages.db`    | Relay envelopes for encrypted conversations                              |

`FRIDAY_CHAT_HOME` relocates Chat data only. The portable Mac launcher uses its own `.data` folder for Chat by default. Protect both directories and the browser profile. The native SQLite file uses the same filesystem protections as the CLI and contains readable private data.

This development build starts a new history. It neither reads nor migrates old turn records. Settings and existing files are not reset. New conversations store the user message, final reply and delivery status in Chat. The local Agent Host encrypts execution records separately in `~/.friday/being/execution.sqlite` using the paired browser credential. The host records events exposed by the Being client, not private model requests or sessions run by the CLI. A record can be truncated or unavailable. Deleting a conversation removes its Chat messages, execution records and native context, not long-term memories.

Open **卡片 → 公开 → 消息卡片** to toggle the live execution card or history shortcut separately and save. Disabling either changes the display, not execution, approvals or retention. Select **查看执行过程** above a reply to fetch that turn's records.
