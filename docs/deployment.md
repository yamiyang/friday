# Shared deployment

For a single-user installation with visual model setup and native Being conversations, see the [personal edition](personal.md). This guide covers a shared Chat and relay service.

## Chat and relay

Run the commands in the [quick start](../README.md#run-a-shared-server). The default server listens on loopback. Compose publishes only 127.0.0.1:8080. A named volume keeps the relay database between container replacements. Retain this volume when updating.

| Variable | Default | Meaning |
| --- | --- | --- |
| HOST, PORT | 127.0.0.1, 8080 | Node listener. Compose uses 0.0.0.0 inside the container. |
| FRIDAY_DB | .data/messages.db | SQLite path relative to the server working directory |
| FRIDAY_RELAY | none | Another relay for the page and local Beings, as a plain ws or wss URL |
| FRIDAY_CHAT_ORIGIN | http://localhost:8080 | Exact public browser origin, including any nonstandard port, without a path or trailing slash |

### Run without Docker

Use Node.js 22.23.2 and pnpm 11.20.0 in the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Use `node --env-file=.env dist/chat.mjs` in place of `pnpm start` to load a local environment file.

## Connect an external service

The shared server serves the web app and encrypted relay only. It has no provider settings, workspace, model process or access to a personal Being. Remove old gateway secrets from the shared server environment when upgrading.

For remote conversations, supply a separately operated [compatible service](architecture.md#streaming-protocol) and its access token in the browser. Use its HTTPS base URL without the protocol suffix. The default path `/agent` is a convenience for deployments with a separate reverse proxy route. Allow the Chat origin on a cross-origin service. Disable buffering for streaming responses. Never expose the personal loopback service through this route.

## Shared HTTPS installation

Set FRIDAY_CHAT_ORIGIN to the public origin, such as https://chat.example.org. Route all requests to the listener through a TLS reverse proxy. Forward WebSocket upgrades on /relay and preserve the browser Origin header. Use the same hostname for invitation links. A Caddy site can proxy all paths.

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
- A GET to /agent/v1/info on the Chat listener returns 404. Test any external service separately. Never put the token in a URL.
- If the connection indicator is green but messages do not arrive, check the public origin, proxy WebSocket routing and that both clients share the same relay. The indicator reflects socket connectivity.
- If tokens appear in a single batch, check reverse proxy buffering and that the chosen model streams its response.
