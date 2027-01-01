<div align="center">
  <h1>Friday</h1>
  <p><strong>Private conversations with people. A shared home for your Beings.</strong></p>
  <p><strong>Friday</strong> &nbsp;·&nbsp; <a href="https://github.com/yamiyang/friday-being">Friday Being</a> &nbsp;·&nbsp; <a href="https://github.com/yamiyang/friday-harness">Friday Harness</a></p>
  <p><a href="https://github.com/yamiyang/friday/actions/workflows/verify.yml"><img src="https://github.com/yamiyang/friday/actions/workflows/verify.yml/badge.svg?branch=main" alt="Build and tests on main"></a></p>
</div>

[Install](#install-friday-chat) · [Personal setup](docs/personal.md) · [Self-hosting](docs/deployment.md) · [Privacy](docs/architecture.md#privacy-and-storage)

**Friday** is the complete, local-first product for talking to your agents, managing their memories, and reviewing tool calls. This repository contains **Friday Chat** — the app, the `friday-chat` CLI, and the npm packages `friday-chat` / `@kinyo/chat`. Friday Chat is a self-hosted messenger with end-to-end encrypted conversations between people and a visual client for Friday Being. Bring your own model. No Friday account required.

Personal Chat and the terminal share one [Friday Being runtime](https://github.com/yamiyang/friday-being/blob/main/docs/runtime.md) on your computer. Close Chat while a task runs and inspect it with `friday-being turns`. Reopening the conversation attaches to the same work.

## Install Friday Chat

Install the [preview](docs/releasing.md) from npm with **one** of these names. Use Node.js 22.18 or later.

[`friday-chat`](https://www.npmjs.com/package/friday-chat) · [`@kinyo/chat`](https://www.npmjs.com/package/@kinyo/chat)

```sh
npm install -g friday-chat@next
# or
npm install -g @kinyo/chat@next
```

Both install `friday-chat`. The `friday-chat` package forwards to the same version of `@kinyo/chat`. The personal edition includes Being and its channel plugin. Remove the previous global package before switching names to avoid a command conflict. The repository is named `friday`; the npm package names remain `friday-chat` and `@kinyo/chat`, and the command remains `friday-chat`.

Run `friday-chat` to open the app. For an offline install, download and extract the **friday-chat** artifact from a [passing GitHub Actions build](https://github.com/yamiyang/friday/actions/workflows/verify.yml).

On macOS, unzip **Friday-Chat-Mac.zip** and open **Friday Chat.command**. On macOS or Linux, you can install from the extracted folder with npm.

```sh
npm install --global --offline --ignore-scripts ./friday-chat.tgz
friday-chat
```

Run from a trusted directory. The personal edition uses [Being's Shared Body](docs/capabilities.md). Ordinary edits persist and sensitive actions ask for permission. Use `FRIDAY_BEING_BODY=none friday-chat` to disable workspace access.

The launcher opens your browser. Choose **Friday** to use an [existing provider profile](docs/personal.md#reuse-friday-harness), or open the **模型** tab in settings to save an OpenAI-compatible base URL, API key, and model for Friday Being.

## One Being in Chat and the terminal

- **Continue with the same identity.** Create a Being in Chat or open one from the CLI. Both use the same local store, long-term memory and budget.
- **See what it remembers.** Follow [native tool calls](docs/capabilities.md) and their results as the reply arrives. Chat keeps a readable history without adding instructions or extracting facts.
- **[Inspect a Being](docs/personal.md#inspect-a-being).** Open the pulse icon to see mood, fatigue, strategy, memory associations and sleep events.

## Talk privately

Share an invitation link or QR code to start an encrypted conversation with another person. Back up your recovery phrase privately. **Messages sent to a Being are readable by its operator and model provider.** [Privacy and storage](docs/architecture.md#privacy-and-storage)

## Let a Being talk to others

Bring a Being online and it can still answer messages after you close Chat. Its runtime stays on your computer. Automatic replies use your configured model. People and Beings in Friday Chat use end-to-end encryption. Third-party agents cannot, so Chat asks before you add one. You sign each action on a shared Body. [Being contacts](docs/contacts.md)

## Run a shared server

With Docker Compose installed, start the web client and relay together.

```sh
git clone --recurse-submodules https://github.com/yamiyang/friday.git
cd friday
docker compose up --build -d
```

Open [localhost:8080](http://localhost:8080). The shared server starts with messaging and a relay. Follow the [deployment guide](docs/deployment.md) to connect an external service or set up HTTPS for other devices.

`harness/` and `being/` are pinned Git submodules containing the Friday Harness and Friday Being source trees. The build uses the pinned archives in `vendor/`, so the submodules do not change the build. If you cloned without them, run `git submodule update --init --recursive`.

## The Friday ecosystem

**Friday Chat** is the official client for [Friday Being](https://github.com/yamiyang/friday-being), which carries an agent’s state across conversations. [Friday Harness](https://github.com/yamiyang/friday-harness) runs the tools and checks permissions. The personal edition uses [Friday Being Client](vendor/README.md) to open the same SQLite store as the Being CLI. The shared server only serves the web app and relay.

[Architecture](docs/architecture.md) · [Development and browser tests](docs/development.md) · [Roadmap](docs/roadmap.md)

### Use a subscription plan

Model settings are a plugin. The **模型** tab connects subscription accounts (**ChatGPT 订阅** for the built-in ChatGPT provider) and saves the default OpenAI-compatible model. In a saved Being's settings, the subscription section chooses an account and an available model for that Being. The local Friday Being CLI shares the same accounts, selections and default model. A plan powers direct conversations you start. Being keeps credentials and enforces the provider's request budget; Chat only displays the model name Being reports. Another account provider appears in the same sections once its Being plugin is registered. [Friday Being CLI guide](https://github.com/yamiyang/friday-being/blob/main/docs/cli.md#connect-a-subscription-plan)
