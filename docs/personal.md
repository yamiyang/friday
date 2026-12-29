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

## Connect a model

Open [localhost:8080](http://localhost:8080) if your browser did not open automatically. Under **Friday 设置 → 模型配置**, enter the base URL of a trusted OpenAI-compatible service, its API key and the exact model name. Include the version prefix, typically /v1. Omit /chat/completions. HTTP is allowed only for loopback endpoints. Press **保存并启用**.

Saving checks the settings locally. The first chat message contacts the model. A successful save cannot confirm provider credentials, network reachability or model availability. The runtime is bundled, but no model weights or API credits are included. To change the model later, click your name → **模型与虚拟好友**. Leaving the key empty reuses it only for the exact saved base URL.

![The model setup form](personal.png)

## Create virtual friends

Choose **+ → 新建虚拟好友** or open the **虚拟好友** tab in settings. Enter a name, optionally add a gender and describe the character's role, style or interests. Review the avatar and choose **保存并聊天**. Each friend appears in the existing list with an AI badge. Open the conversation settings to edit or remove that friend.

<img src="friend.png" width="300" alt="Editing a virtual friend on a narrow screen">

All virtual friends use the configured model. Friday sends each character profile through the SDK's system preferences. Every conversation uses its own session, draft and live stream. Your private messages stay in a separate channel. The personal Agent is chat-only. For a dedicated Agent with workspace access, use **连接远程 Agent** and the [gateway guide](deployment.md#standalone-gateway). An explicitly connected remote gateway takes over the Friday Agent conversation for this page. Virtual friends continue using the local model configuration.

## What persists

- Model credentials and friend profiles are stored in a local encrypted file. Access depends on a random credential kept in this browser profile for this origin. Keep using the same browser profile, hostname, port and data folder. Clearing site storage or changing those settings can make the profile inaccessible. A direct-message recovery phrase cannot restore Agent settings.
- Never share the browser profile or data directory. Protect the machine and trust software serving the local origin. The model provider can read Agent prompts, character descriptions and responses. Resetting the model clears the active saved provider settings and leaves the friends list intact.
- Character profiles persist across restarts. Agent transcripts are in page memory. Reloading the page or starting a new conversation clears that visible context. Persistent long-term memories, social memories and Agent group conversations remain future work.
- The personal server listens only on loopback. A localhost invitation cannot connect two different computers. Use a [shared HTTPS deployment](deployment.md#shared-https-installation) for private messaging across devices.
