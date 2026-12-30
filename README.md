<div align="center">
  <img src="apps/pwa/public/icon.svg" width="66" alt="">
  <h1>Friday Chat</h1>
  <p>The official web client for <a href="https://github.com/yamiyang/friday">Friday Agent</a> and a lightweight place for private conversations.</p>
  <p><a href="docs/personal.md">Install Friday Chat</a> · <a href="#connect-your-agent">Connect your Agent</a> · <a href="docs/deployment.md">Deploy</a> · <a href="docs/architecture.md">Architecture</a></p>
</div>

![Friday Agent rendering a file operation, result and answer in the original Friday conversation view](docs/agent.png)

Friday Chat keeps the original Friday conversation list, message bubbles, Markdown, keyboard behavior, light and dark themes, and mobile layout. The desktop and phone screenshots show isolated browser sessions from an automated test with a local model fixture.

- **Private conversations.** Open the app without signing up. Share an invitation or scan its QR code on a second device. Exchange end-to-end encrypted text, quote messages and resume encrypted drafts.
- **Your own Friday Agent.** Use an integrated or separate gateway. Follow the streamed answer and provider-supplied progress, inspect tool inputs and results, and allow or reject sensitive actions. The Agent sees only what you send to its conversation and any tool context it is granted.
- **Pick up where you left off.** The personal edition saves Agent conversations in local SQLite. Open **历史对话** to resume a thread. **新对话** gives you a fresh model context and keeps the Agent’s pinned notes. [How history works](docs/personal.md#resume-a-conversation)
- **Automatic memory.** Local Agents can learn names and preferences from completed conversations. Inspect or forget individual items in **Agent 设置**. Local extraction is on by default. [Optional model assistance](docs/personal.md#automatic-memory) uses an extra provider request.
- **One deployment.** A Node process serves the installable web app and a SQLite-backed relay. Turn on the bundled Friday SDK gateway only when needed.

## Install Friday Chat

[Download a passing build](https://github.com/yamiyang/friday-chat/actions/workflows/verify.yml) and extract its **friday-chat** artifact. The personal edition includes Friday Agent. It requires Node.js 22.18 or later.

On macOS, unzip **Friday-Chat-Mac.zip** and double-click **Friday Chat.command**. Or install the bundled tarball from its download folder.

```sh
npm install --global --offline --ignore-scripts ./friday-chat.tgz
friday-chat
```

Already use Friday Agent? Open the browser launched by `friday-chat`. When the launcher can read your [existing provider settings](docs/personal.md#reuse-friday-agent), choose **Friday** and start chatting. A model you saved separately in Chat still takes precedence.

For a new setup, enter a trusted OpenAI-compatible base URL, API key and model name, then choose **保存并启用**. Friday is the first Agent created for you. Choose **+ → 新建 Agent** to add another. Each Agent has its own identity, pinned memory, conversations, skill selection and MCP permissions. Open **Agent 设置** from a conversation or click your name → **Agent 管理** to edit or delete any Agent, including Friday.

<img src="docs/agent-roster.png" width="440" alt="Agent management showing Friday and a second Agent in one list">

**Local access.** The paired browser gets real file tools and a host terminal. Agents start in separate workspaces. Use `friday-chat --workspace ./project` for a shared project. Ordinary edits and safe inspections run directly, sensitive operations require approval. An approved shell command can reach beyond the workspace. See [local tools and permissions](docs/personal.md#local-files-and-terminal) and [skills and MCP](docs/capabilities.md). [Personal setup, screenshots and data locations](docs/personal.md)

## Run a shared server

With Docker Compose, run this from the repository root.

```sh
docker compose up --build -d
```

Or use Node 22.23.2 and pnpm 11.20.0.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Open [localhost:8080](http://localhost:8080). Use the same hostname throughout. Different browser origins have separate identities.

1. Open your profile and back up the recovery phrase privately. Anyone with it can use your identity.
2. Choose **我的邀请链接**. Open the link in a separate browser profile, review the contact and send a message. Accept the request on the first device.
3. For another physical device, use a shared HTTPS deployment. A localhost invitation always points at the device opening it.

## Connect your Agent

The shared server defaults to private chat and relay only. To enable the integrated gateway, copy the example once and fill in the settings in your private environment file.

```sh
cp -n .env.example .env
openssl rand -hex 32
```

Use the generated value for `FRIDAY_CHAT_TOKEN`. Set `FRIDAY_WITH_AGENT=1` and provide `FRIDAY_BASE_URL`, `FRIDAY_MODEL` and `FRIDAY_API_KEY` for your OpenAI-compatible model. Restart with `docker compose up -d --build` or `node --env-file=.env dist/chat.mjs`.

Select **Friday → 连接 Agent**. Keep the default gateway address and paste only the chat token. For an existing installation of Friday, run the [standalone gateway](docs/deployment.md#standalone-gateway) on its machine. The gateway starts its own Friday SDK session. It does not attach to a running CLI terminal.

**Trust boundary.** Person-to-person messages are encrypted on the client. Messages sent to an Agent are readable by its operator and model provider. Protect the browser profile, use a trusted HTTPS origin and verify your contacts' public keys. Read the [storage and privacy notes](docs/architecture.md#privacy-and-storage) before deploying.

## Development

```sh
pnpm typecheck
pnpm coverage
pnpm build
pnpm exec playwright install chromium
pnpm smoke
node scripts/pack.mjs
pnpm smoke:personal
pnpm pack:mac
```

The coverage gate requires 100% of statements, branches, lines and functions across the application, local libraries, server and runtime entry points. Tests exercise the pinned Friday SDK with model doubles. The browser test runs the built server, two browser profiles, a temporary database, and a disposable workspace on loopback.

[Deployment](docs/deployment.md) · [Protocol and architecture](docs/architecture.md) · [Development guide](docs/development.md) · [Phase two](docs/roadmap.md)
