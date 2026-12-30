# Friday Chat personal edition

The personal package includes the web client, local message relay, Friday Being and the Friday Agent SDK. A single process starts them together. No separate Agent CLI, Docker, npm login, Chat token or environment file is required. The runtime requires Node.js 22.18 or later. The interface uses Chinese labels.

## Start

Download the **friday-chat** artifact from a [passing build](https://github.com/yamiyang/friday-chat/actions/workflows/verify.yml). Sign in with a GitHub account that has access to this repository. Extract the artifact and choose one installation method.

**macOS** — Extract Friday-Chat-Mac.zip. Put the Friday Chat folder in a permanent location and double-click **Friday Chat.command**. Keep its Terminal window open while chatting. The launcher looks for an installed Node.js runtime on PATH and in common Homebrew and nvm locations. The folder contains the executable files and a hidden .data directory once launched. Preserve that directory during updates and never share your live data folder.

**macOS or Linux with npm** — Run these commands in the folder containing the downloaded tarball.

```sh
npm install --global --offline --ignore-scripts ./friday-chat.tgz
friday-chat
```

The alias `fridai-chat` runs the same package. The tarball bundles all application dependencies. The npm version stores its data under ~/.friday-chat by default. Set FRIDAY_CHAT_HOME to choose another directory. The launcher accepts `--no-open` and `--port 8081`. Stop the service with Ctrl+C.

## Friday Being

Each local Agent runs through the bundled Friday Being library. No separate `friday-being` process or second set of credentials is required. The existing Agent editor, capabilities and workspace approvals remain available.

Ask how the Agent is feeling. If the model chooses `introspect`, the conversation shows a read-only **内省** card. It displays a short impression. The tool runs locally, and the follow-up model call counts toward the normal turn budget. The model must support tool calls.

The personal edition keeps a separate encrypted journal of recent outcomes for each browser and Agent. A new conversation starts with fresh dialogue context and retains the Agent’s state. Renaming the Agent preserves this journal. Deleting it removes the journal. Previous Chat messages remain readable. The upgrade starts learning from new outcomes without replaying prior chats.

Chat keeps its own identity, history, memory and permissions. A matching terminal name grants no access to a private CLI database. The hosted mode starts no scheduled worker, outbound check-ins or extra Critic calls. Optional automatic memory extraction has its own setting.

## Reuse Friday Agent

Start `friday-chat` and use the browser it opens. If you already have a working Friday CLI profile, choose **Friday** to chat. Click your name → **Agent 管理 → 模型配置** to check the active model. The linked view shows the provider URL and model name. The local service holds the key in memory. It never returns the inherited key to the browser or saves a copy in the Chat profile.

- The personal launcher reads `~/.friday/config.json` on startup. It uses the OpenAI-compatible provider's `baseURL`, `model` and the environment variable named by `apiKeyEnv`. Both older `hands` profiles and newer `body` profiles work. Without a config file, you can supply `FRIDAY_BASE_URL`, `FRIDAY_MODEL` and `FRIDAY_API_KEY` together. Restart Chat to pick up changes.
- If you use `--no-open`, open the launch link printed in your terminal within two minutes. Keep it private. It pairs a single local browser profile with the Agent. The page removes the one-time ticket immediately. Use the usual [local address](http://localhost:8080) in that browser afterwards. To switch browsers or replace an expired link, stop the service and launch again. Pairing a different browser transfers access to the linked model. Conversations and Agent lists stay with their original browser.
- A model saved in Chat takes priority. Choose **使用本机 Friday Agent 配置** to discard that override and follow the Agent again. **手动配置** requires a separate key. **清除配置** keeps your Agents and disconnects the model until you choose to reconnect. These actions leave the CLI profile and Keychain unchanged.
- The personal client uses its bundled SDK and separate conversation sessions. It imports no terminal history or saved Body selection. The desktop launcher supplies its own local Body to the paired browser. Shared server and Docker deployments never auto-load the desktop profile.

### macOS Keychain

A shell wrapper that loads a key only for the `friday` command cannot export it to other applications. When the key already lives in macOS Keychain, you can give the personal launcher a reference to the same generic password. Store the following metadata in `~/.friday-chat/agent-keychain.json`, replacing each example value with the matching local setting. Keep the file private and owned by your account. Leave the password itself in Keychain.

```json
{
  "baseURL": "https://provider.example/v1",
  "apiKeyEnv": "FRIDAY_API_KEY",
  "service": "org.example.friday",
  "account": "local-user"
}
```

The launcher consults Keychain only if the environment key is missing and both the URL and variable name match the CLI profile exactly. It never sources shell scripts. The reference lives under your home directory even for portable installs. If access fails, Chat still offers manual setup.

## Connect a model manually

Under **Agent 设置 → 模型配置**, enter the base URL of a trusted OpenAI-compatible service, its API key and the exact model name. Include the version prefix, typically /v1. Omit /chat/completions. HTTP is allowed only for loopback endpoints. Press **保存并启用**.

Saving checks the settings locally. The first chat message contacts the model. A successful save cannot confirm provider credentials, network reachability or model availability. The runtime is bundled, but no model weights or API credits are included. To change the model later, click your name → **Agent 管理 → 模型配置**. When editing a manually saved model, leaving the key empty reuses it only for the exact saved base URL.

![The model setup form](personal.png)

## Configure independent Agents

Friday is the first entry in a new Agent list. You can rename, edit or delete it like any other Agent. The list holds up to 21 Agents. Deleting the last one leaves an empty list even after a restart. Open a conversation and select **Agent 设置** to edit its name, optional gender, role and private memory. Write stable facts and preferences in the memory field. Save a blank value to clear those notes. The host injects only that Agent's identity, notes and selected skills into the system prompt. A saved profile replaces the generic coding identity. Editing an Agent clears its model context. Its prior conversations stay available to read. Other Agents keep their own context.

Each Agent can have a different selection from the [local skills and MCP catalog](capabilities.md). A model cannot grant itself tools. MCP calls always require an explicit decision. Configure a capability once in the catalog and opt individual Agents in through their checkboxes. Only the paired browser can use these capabilities.

### Local files and terminal

The paired personal browser uses Friday's LocalBody with the same per-action review policy as the CLI. Each Agent gets its own persistent directory under `FRIDAY_CHAT_HOME/workspaces/<browser hash>/<agent ID>`. File tools use relative paths. Simple inspections such as `pwd`, `ls` and `git status` run directly. Sensitive paths and commands require approval. Ordinary file writes can take effect immediately. Review the command, arguments and result in the chat timeline.

To give all local Agents access to the same existing project, specify it on launch.

```sh
friday-chat --workspace ./my-project
```

The local terminal runs as your operating system user. A workspace sets the starting directory and constrains file tools. It cannot confine approved shell commands. Set `FRIDAY_LOCAL_EXEC=0` to disable the terminal. Use `--trust` only for a launch where you accept all local commands and file changes without confirmation. This switch does not waive MCP approvals. Unpaired browsers do not receive desktop tools.

## Create and manage Agents

Choose **+ → 新建 Agent** or click your name → **Agent 管理 → 新建 Agent**. Enter a name, optionally add a gender and describe the role, style or interests. Review the avatar and choose **保存并聊天**. Every Agent appears with the same badge and connection status. Use **Agent 设置** in any conversation to open the same editor. Choose **删除 Agent** and confirm to remove a profile.

<img src="agent-sidebar.png" width="260" alt="Two Agents in the sidebar">
<img src="agent-editor.png" width="300" alt="Editing an Agent on a narrow screen">

All local Agents share the configured model. Each conversation has its own session, draft and live stream. Human conversations stay in a separate channel. Use **连接远程 Agent** and the [gateway guide](deployment.md#standalone-gateway) to connect a remote gateway. It appears in a separate conversation for this page. Its identity and tools are managed by its operator.

## Automatic memory

Open **Agent 设置** and choose **查看自动记忆** to see what this Agent has learned. Use **忘记** to remove a fact or **清空自动记忆** to clear the list. The switch **自动记忆** is on by default for local Agents. Turning it off pauses learning and recall while preserving the list. Save the Agent after changing either switch.

<img src="agent-auto-memory.png" width="402" alt="Inspecting learned facts and forgetting individual entries">

Local extraction uses Chinese and English rules for explicit names, preferences, occupations, projects and other stable facts. For example, send “我叫小南，以后用中文回复我。” After the answer finishes, start a new conversation. The Agent can use that name and language. Say “以后叫我小树” to update your name. Up to 24 entries are kept per Agent. Your manual notes are independent and take priority.

**模型辅助提炼** is off by default. Enabling it permits one additional background request for an eligible first-person statement missed by local rules. The configured provider receives the current statement and extraction instructions. There is no history, workspace access or tool access in this request. This may incur a charge. Automatic extraction can miss details or retain an unintended fact. Keep sensitive data out of chat and review the list when needed.

Forgetting an item removes it from automatic memory. Earlier conversations, their model context and provider logs are separate. Start a new thread after forgetting to avoid including the original messages. Learning begins with new successful conversations after this upgrade.

## Resume a conversation

Open a local Agent after reloading the page or restarting the app. Chat loads its most recently active conversation. Use **历史对话** in the chat header to switch threads. Choose **更早的对话** for more threads or **加载更早的消息** inside a long conversation. Reading history makes no model or tool calls.

<img src="agent-history.png" width="440" alt="Two saved conversations in the history picker">

Choose **新对话** for a clean thread. The previous one stays in the list. A conversation is saved when you first send a message. Use the trash button in **历史对话** and confirm to delete one conversation. Wait for any active reply in that conversation to finish first.

| Data | Scope | What happens on deletion |
| --- | --- | --- |
| History | One conversation, including messages, completed tool results and usage | Deleting a conversation removes its timeline and results |
| Model context | Recent completed exchanges and short excerpts of older ones in that conversation | Deleting the thread also removes this context. Changes to the model or Agent settings reset the affected context |
| Long-term memory | Manual notes and optional learned facts, shared across one Agent’s conversations | Deleting a conversation keeps both. Manage them separately in **Agent 设置** |

Only your own statements in completed Agent exchanges can become automatic memories. The status **等待模型响应** means Chat is waiting for provider data. After ten seconds, the elapsed time and a stop button appear. A 45-second gap without model progress ends the model wait. Approval time does not count toward that gap. An interrupted exchange may show only part of the answer. It stays out of future model context. Check the actual workspace before repeating any interrupted action. Approval requests and live thinking are never restored.

### Upgrading

Before upgrading, copy any text you want to keep from an old tab. Earlier releases held Agent messages only in the page. An upgrade cannot recover lost messages. Restart the personal service and open Chat in the same browser profile on the same hostname and port.

On first access, the app imports that browser’s encrypted settings, Agent IDs, notes and selections into SQLite. It renames the original file to `personal/<browser hash>.bin.migrated` after the transaction commits. This encrypted backup is a snapshot. Later changes and deletions leave it untouched. Keep it private and remove it when you no longer need it. Workspaces remain in place.

## What persists

- The npm launcher stores Agent data in `~/.friday-chat/agent.db` by default. The portable Mac folder uses `.data/agent.db` inside that folder. Set `FRIDAY_CHAT_HOME` to use another directory with the npm launcher. Run one personal service per directory. Stop the service before copying the complete data directory for a backup.
- The service encrypts content including manually saved model credentials. It uses a random credential in the browser’s site storage. Clearing that storage, moving to another browser profile or switching the origin can make the data inaccessible. The direct-message recovery phrase cannot unlock Agent data. Protect both the browser and the data directory.
- The model provider can read submitted prompts, the selected Agent’s notes and replies. Disconnecting the provider clears the active override and leaves history readable. Deleting an Agent removes its active settings, notes, conversations, results and context from the database. Workspace files, external logs and separate backups remain.
- Personal history applies to local Agents. A separately connected remote gateway keeps its previous session behavior. Human messages use their own encrypted relay. For conversations between computers, see [shared HTTPS deployment](deployment.md#shared-https-installation).
