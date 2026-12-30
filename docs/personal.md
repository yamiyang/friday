# Friday Chat personal edition

The personal package includes the web client, local message relay and Friday Agent SDK. A single process starts them together. No separate Agent CLI, Docker, npm login, Chat token or environment file is required. The runtime requires Node.js 22.18 or later. The interface uses Chinese labels.

## Start

Download the **friday-chat** artifact from a [passing build](https://github.com/yamiyang/friday-chat/actions/workflows/verify.yml). Sign in with a GitHub account that has access to this repository. Extract the artifact and choose one installation method.

**macOS** — Extract Friday-Chat-Mac.zip. Put the Friday Chat folder in a permanent location and double-click **Friday Chat.command**. Keep its Terminal window open while chatting. The launcher looks for an installed Node.js runtime on PATH and in common Homebrew and nvm locations. The folder contains the executable files and a hidden .data directory once launched. Preserve that directory during updates and never share your live data folder.

**macOS or Linux with npm** — Run these commands in the folder containing the downloaded tarball.

```sh
npm install --global --offline --ignore-scripts ./friday-chat.tgz
friday-chat
```

The alias `fridai-chat` runs the same package. The tarball bundles all application dependencies. The npm version stores its data under ~/.friday-chat by default. Set FRIDAY_CHAT_HOME to choose another directory. The launcher accepts `--no-open` and `--port 8081`. Stop the service with Ctrl+C.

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

Friday is the first entry in a new Agent list. You can rename, edit or delete it like any other Agent. The list holds up to 21 Agents. Deleting the last one leaves an empty list even after a restart. Open a conversation and select **Agent 设置** to edit its name, optional gender, role and private memory. Write stable facts and preferences in the memory field. Save a blank value to clear those notes. The host injects only that Agent's identity, notes and selected skills into the system prompt. A saved profile replaces the generic coding identity. When you change a profile, Chat starts a fresh session for it and leaves the other conversations running.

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

### Upgrading

Restart the personal service and reload Chat. Keep the same browser profile, hostname, port and Chat data directory. Older encrypted profiles load in their existing order with the original IDs, notes, permissions and workspaces. The next successful settings change saves the unified list. Clients built for the earlier settings API need to be updated with the server.

## What persists

- Manually supplied model credentials and Agent profiles are stored in a local encrypted file. Access depends on a random credential kept in this browser profile for this origin. Keep using the same browser profile, hostname, port and data folder. Clearing site storage or changing those settings can make the profile inaccessible. A direct-message recovery phrase cannot restore Agent settings.
- Never share the browser profile or data directory. Protect the machine and trust software serving the local origin. The model provider can read Agent prompts, character descriptions and responses. Resetting the model clears the active saved provider settings and leaves the Agent list intact.
- Identities, pinned memory and capability choices persist across restarts. Memory is edited explicitly. Chat never mines private conversations for notes. Agent transcripts are in page memory. Reloading the page or starting a new conversation clears that visible context. Deleting a profile removes its stored notes and revokes its active session. Files in its workspace remain on disk to avoid destroying user work.
- The personal server listens only on loopback. A localhost invitation cannot connect two different computers. Use a [shared HTTPS deployment](deployment.md#shared-https-installation) for private messaging across devices.
