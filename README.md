<div align="center">
  <h1>Friday Chat</h1>
  <p><strong>One place to talk to people and work with your agents.</strong></p>
  <p><a href="https://github.com/yamiyang/friday">Friday Agent</a> &nbsp;·&nbsp; <a href="https://github.com/yamiyang/friday-being">Friday Being</a> &nbsp;·&nbsp; <strong>Friday Chat</strong></p>
  <p><a href="https://github.com/yamiyang/friday-chat/actions/workflows/verify.yml"><img src="https://github.com/yamiyang/friday-chat/actions/workflows/verify.yml/badge.svg?branch=main" alt="Build and tests on main"></a></p>
</div>

[Install](#install-friday-chat) · [Personal setup](docs/personal.md) · [Self-hosting](docs/deployment.md) · [Privacy](docs/architecture.md#privacy-and-storage)

Friday Chat is a self-hosted messenger with end-to-end encrypted conversations between people and a workspace for personal agents. Bring your own model. No Friday account required.

[See a tool call](docs/agent.png) · [Review a sensitive action](docs/approval.png) · [Browse conversation history](docs/agent-history.png)

## Install Friday Chat

Download the **friday-chat** artifact from a [passing GitHub Actions build](https://github.com/yamiyang/friday-chat/actions/workflows/verify.yml) and extract it. Use Node.js 22.18 or later.

On macOS, unzip **Friday-Chat-Mac.zip** and open **Friday Chat.command**. On macOS or Linux, you can install from the extracted folder with npm.

```sh
npm install --global --offline --ignore-scripts ./friday-chat.tgz
friday-chat
```

The launcher opens your browser. Choose **Friday** to use an [existing provider profile](docs/personal.md#reuse-friday-agent), or enter an OpenAI-compatible base URL, API key, and model in settings.

## Work with your agents

- **Give each agent its own space.** Choose its name, personality, workspace, [skills, and MCP tools](docs/capabilities.md). Friday is the first agent. You can edit or replace it.
- **Follow the work.** Watch replies stream in, inspect tool inputs and results, and approve or reject sensitive actions.
- **Keep what matters.** A new thread clears the dialogue context. Each agent keeps its own [learned preferences](docs/personal.md#automatic-memory), which you can inspect or delete.

The personal edition runs real file and terminal tools. Ordinary edits can run automatically. An approved shell command can reach beyond the workspace. [Local permissions](docs/personal.md#local-files-and-terminal)

## Talk privately

Share an invitation link or QR code to start an encrypted conversation with another person. Back up your recovery phrase privately. **Messages sent to an agent are readable by its operator and model provider.** [Privacy and storage](docs/architecture.md#privacy-and-storage)

## Run a shared server

With Docker Compose installed, start the web client and relay together.

```sh
git clone https://github.com/yamiyang/friday-chat.git
cd friday-chat
docker compose up --build -d
```

Open [localhost:8080](http://localhost:8080). The shared server starts with messaging and a relay. Follow the [deployment guide](docs/deployment.md) to enable an agent gateway or set up HTTPS for other devices.

## The Friday ecosystem

**Friday Chat** is the official client for [Friday Being](https://github.com/yamiyang/friday-being), which carries an agent’s state across conversations. [Friday Agent](https://github.com/yamiyang/friday) runs the tools and checks permissions. The personal edition bundles both. Its journals stay separate from the Being CLI.

[Architecture](docs/architecture.md) · [Development and browser tests](docs/development.md) · [Roadmap](docs/roadmap.md)
