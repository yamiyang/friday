# Shared deployment

For a single-user installation with visual model setup and Agent management, see the [personal edition](personal.md). This guide covers a shared Chat and relay service.

## Chat and relay

Run the commands in the [quick start](../README.md#run-a-shared-server). The default server listens on loopback. Compose publishes only 127.0.0.1:8080. A named volume keeps the relay database between container replacements. Retain this volume when updating.

| Variable | Default | Meaning |
| --- | --- | --- |
| HOST, PORT | 127.0.0.1, 8080 | Node listener. Compose uses 0.0.0.0 inside the container. |
| FRIDAY_DB | .data/messages.db | SQLite path relative to the server working directory |
| FRIDAY_CHAT_ORIGIN | http://localhost:8080 | Exact public browser origin, including any nonstandard port, without a path or trailing slash |
| FRIDAY_WITH_AGENT | 0 | Set to 1 to serve the Agent at /agent |
| FRIDAY_CHAT_TOKEN | unset | Separate owner credential, at least 32 printable ASCII characters without spaces |
| FRIDAY_BASE_URL | unset | OpenAI-compatible base URL, including any version prefix |
| FRIDAY_API_KEY, FRIDAY_MODEL | unset | Provider credentials and model name used on the server |
| FRIDAY_WORKSPACE | unset | Optional dedicated directory for the Node gateway. Compose grants no host directory. |

The optional gateway requires all four token and provider fields. Only the gateway receives the provider key. A workspace grants automatic file reads to the model and allows writes after per-action review. Give it a dedicated directory containing only files the model may see. Keep environment files, credentials and relay data outside it. No shell tools are granted.

### Enable the bundled gateway

Copy `.env.example` to a private `.env` file. Set `FRIDAY_WITH_AGENT=1`, supply your provider settings, and generate a separate `FRIDAY_CHAT_TOKEN` with `openssl rand -hex 32`. Apply the changes with `docker compose up -d --build`. In the Friday conversation, connect to the default gateway using the chat token. Keep the provider key on the server.

### Run without Docker

Use Node.js 22.23.2 and pnpm 11.20.0 in the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Use `node --env-file=.env dist/chat.mjs` in place of `pnpm start` to load a local environment file.

## Standalone gateway

On the Agent host, build this repository and supply the four credential and provider fields above. Set FRIDAY_CHAT_ORIGIN to the actual origin of the Chat web app. The standalone process always starts an Agent, independent of FRIDAY_WITH_AGENT.

```sh
pnpm install --frozen-lockfile
pnpm build
node --env-file=.env dist/server.mjs
```

The standalone default is http://127.0.0.1:8788. With exported environment variables, `pnpm agent` is equivalent. Use that base address directly for a local browser or put it behind HTTPS on a private network. Do not append /v1 or a model endpoint. The browser adds the protocol path. Never send an owner token to a gateway you do not control.

The gateway is for one owner. Run separate processes, tokens and workspaces for separate owners. It is not a multi-tenant sandbox. An existing Friday CLI can keep running alongside it. CLI-specific profiles, remote bodies and CLI transcripts are separate.

## Shared HTTPS installation

Set FRIDAY_CHAT_ORIGIN to the public origin, such as https://chat.example.org. Route all requests to the listener through a TLS reverse proxy. Forward WebSocket upgrades on /relay and preserve the browser Origin header. Disable response buffering on /agent/v1/run, and allow streams to run for at least 195 seconds. Use the same hostname for invitation links. A Caddy site can proxy all paths.

```caddyfile
chat.example.org {
    reverse_proxy 127.0.0.1:8080 {
        flush_interval -1
    }
}
```

Use a private network or add ingress controls before exposing the relay. Anyone who can reach the relay can submit signed events. Delivery is filtered by authenticated recipient. Cap traffic, monitor disk usage and plan retention. The built-in service does not provide registration, quotas per customer, moderation, or automatic expiration of stored envelopes.

## Checks

- A GET to / should return the Chat page. With an Accept header of application/nostr+json, /relay should return the relay information document.
- If the Agent is off, /agent/v1/info returns 404. If enabled, an unauthenticated request returns 401. Never put the token in a URL.
- If the connection indicator is green but messages do not arrive, check the public origin, proxy WebSocket routing and that both clients share the same relay. The indicator reflects socket connectivity.
- If tokens appear in a single batch, check reverse proxy buffering and that the chosen model streams its response.
