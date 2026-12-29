# Skills and MCP tools for virtual friends

A skill adds instructions to a friend's model context. An MCP grant lets the model propose a call to a specific tool. Every call needs your approval, including tools that appear to be read-only.

## Set up a catalog

1. Stop the [personal launcher](personal.md). Create `capabilities.json` in the Chat data directory. The npm launcher defaults to `~/.friday-chat`, the portable macOS launcher uses its `.data` folder, and `FRIDAY_CHAT_HOME` selects a custom directory.
2. Add the skills and tools you trust. The example assumes you already run an MCP server at the specified address and it implements `get_weather` with one required string argument named `city`. Friday does not install or launch the server.
3. Start Friday Chat. Edit a virtual friend and select the entries under **Skills** and **MCP**. Save the friend. Each friend has its own selections.
4. Ask that friend for the weather in a city. Check the proposed tool name and arguments before approving. A rejection prevents the MCP request. On approval, the result goes to the conversation and the selected model provider.

```json
{
  "skills": [
    {
      "id": "brief",
      "name": "Brief answers",
      "instructions": "Give the answer in one sentence. Include units for measurements."
    }
  ],
  "mcp": [
    {
      "id": "forecast",
      "name": "City forecast",
      "url": "http://127.0.0.1:9000/mcp",
      "tool": "get_weather",
      "fields": ["city"]
    }
  ]
}
```

No catalog gives an empty list. Either list may be omitted. The launcher reads a regular UTF-8 JSON file of at most 128 KiB. Symbolic links, hard links, invalid entries and unknown properties cause validation to fail. Correct the whole catalog before restarting.

| Field             | Requirement                                                                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skills`, `mcp`   | Up to 12 entries per list.                                                                                                                                                                                                                        |
| `id`              | Unique within its list. Use 1–32 lowercase letters, digits or hyphens, starting with a letter. Keep IDs stable when renaming a display label.                                                                                                     |
| `name`            | Nonblank display name of at most 80 characters.                                                                                                                                                                                                   |
| `instructions`    | Nonblank skill text of at most 2,000 characters. The model provider receives this text.                                                                                                                                                           |
| `url`             | Exact MCP endpoint, up to 2,048 characters. Use HTTPS, or HTTP on `localhost`, `127.0.0.1` or `[::1]`. Credentials, query strings, fragments and redirects are rejected.                                                                          |
| `tool`            | Exact server-side tool name, 1–128 ASCII letters, digits, underscores, dots or hyphens.                                                                                                                                                           |
| `fields`          | Up to 16 unique, required string arguments. Use an empty list for no arguments. Names start with an ASCII letter, followed by letters, digits, underscores or hyphens, up to 64 characters. The names `constructor` and `prototype` are reserved. |
| `protocolVersion` | Optional. Defaults to `2026-07-28`. Set it to `2025-11-25` for servers requiring an initialization handshake.                                                                                                                                     |

## Approval and data boundaries

Keep the catalog private and writable only by trusted administrators. Review the server URL, tool definition and data access before granting it to a character. Changing the endpoint or tool behind a selected ID changes what future approvals authorize. Use a fresh ID for a different capability.

The SDK exposes `mcp.forecast` in the example, with the provider alias `mcp_forecast`. The catalog pins the destination, tool and argument names. A conversation cannot discover extra tools, choose another endpoint or supply HTTP headers. The adapter forwards only the approved arguments and MCP protocol metadata. It does not send the Chat token, model key, browser cookies, local files or environment variables. Avoid putting secrets in instructions or arguments. The MCP service itself may have access to private data or perform external actions.

## Transport and failure behavior

The adapter targets **JSON responses** over [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http). By default it sends one [tools/call](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) request with per-request protocol metadata. With the older [2025-11-25 lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle), it initializes a fresh connection for each approved call, sends the initialized notification and uses any assigned [session ID](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) only at that endpoint. Session cleanup is best effort.

Use tools that return text blocks. SSE replies, binary content, interactive requests for more input, OAuth, custom headers and dynamic tool discovery are unsupported. Each dispatch has a 30-second deadline. The adapter limits arguments and returned text to 24 KiB each and an individual JSON response to 64 KiB. A conversation retains up to 256 execution receipts and refuses further executions when full.

A tool-reported error becomes `MCP_TOOL_ERROR`. Friday never automatically retries a dispatched MCP call. Stopping a turn aborts its request. An interruption can leave the remote action's outcome unknown. Check the server before approving another attempt.
