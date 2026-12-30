# Development

Use the Node and pnpm versions pinned at the repository root. Write a failing regression first, implement the smallest change that passes it and refactor under the full suite. Keep project documentation and code comments in English. Keep the original Chinese interface labels and reuse the existing Friday components.

- Run `pnpm dev:relay` and `pnpm dev` in separate terminals for local UI work. Vite proxies /relay and the optional gateway. Set FRIDAY_CHAT_ORIGIN=http://localhost:5173 on the standalone gateway for that development origin.
- Run `pnpm typecheck`, `pnpm coverage`, `pnpm build` and `pnpm smoke` before submitting changes. Install the Playwright Chromium binary once. The browser suite starts its own loopback processes.
- Keep credentials, browser state and relay databases out of version control. Use local test providers only. Do not connect unit tests to live models.
- Keep the original styles.css as the source of chat geometry and theme variables. Limit agent.css to new dialog and timeline elements. Preserve the existing layout, Markdown safety, keyboard, IME and encrypted draft tests.
- Treat the client, gateway and model as separate trust boundaries. Validate network input at each boundary. Bind decisions to a live session and action. Never render model or contact data as raw HTML.

The monorepo contains the PWA, relay, gateway and their shared chat libraries. The pinned dependencies under vendor have separate upstream unit suites in Friday Being and Friday Agent. Refresh the [Being snapshot](../vendor/friday-being/README.md) from a passing upstream checkout. Chat coverage includes the application and local libraries, including the Agent adapter. The smoke test exercises the actual SDK with a local model fixture.

## Personal packaging

Use `pnpm desktop --no-open` after a build to exercise local settings. Use `pnpm pack:chat` to build and stage a self-contained npm tarball in .release. Run `pnpm smoke:personal` to install it into a temporary offline prefix and exercise the settings, mocked compatible provider, Agent management, automatic CLI profile reuse and single-use link isolation across fresh browser contexts. The test also stops and relaunches the packaged service on the same origin, restores a synthetic browser identity, inspects the next provider request and checks history switching, deletion and tool results. Use a disposable home and a local provider double for all persistence tests. On macOS or Linux with zip and unzip installed, `pnpm pack:mac` creates and checks a portable Mac folder from that same tarball. Only the application files are staged. The Mac launcher creates data on first start.
