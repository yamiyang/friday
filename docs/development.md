# Development

Use the Node and pnpm versions pinned at the repository root. Write a failing regression first, implement the smallest change that passes it and refactor under the full suite. Keep project documentation and code comments in English. Keep the original Chinese interface labels and reuse the existing Friday components.

- Run `pnpm dev:relay` and `pnpm dev` in separate terminals for local UI work. Vite proxies the relay path. Use a separate test service for remote browser flows.
- Run `pnpm typecheck`, `pnpm coverage`, `pnpm build` and `pnpm smoke` before submitting changes. Install the Playwright Chromium binary first: the interface tests in `apps/pwa/test/ui` draw to a real canvas, so coverage needs it as well as the smoke suite. The smoke suite starts its own loopback processes.
- Keep credentials, browser state and relay databases out of version control. Use local test providers only. Do not connect unit tests to live models.
- Draw the whole interface with Motmot. Reach for a component from `motmot-ui` before writing one, and do not add DOM views or stylesheets. Preserve the existing layout, Markdown safety, keyboard, IME and encrypted draft tests.
- Treat the client, gateway and model as separate trust boundaries. Validate network input at each boundary. Bind decisions to a live session and action. Never render model or contact data as raw HTML.

Chat owns the PWA, relay, pairing, transport and conversation storage. The [pinned client](../vendor/README.md) owns compatibility with the native runtime. Keep the client dependency out of the shared server. The tests in `tests/contacts.test.ts` run the native Being against a real relay and a model double. The boundary tests inspect its bundle graph and guard against native policy and schema access in application code. The shared browser suite simulates an external service.

## Personal packaging

Use `pnpm desktop --no-open` after a build to exercise local settings. Use `pnpm pack:chat` to build and stage a self-contained npm tarball in .release. Run `pnpm smoke:personal` to install it under a disposable home, pair a real browser, write and read a native claim, restart the server and check isolation. With the matching CLI installed, `CHECK_BEING_CLI=1 pnpm smoke:personal` also checks the CLI directory and compares complete CLI and Chat requests to the same loopback provider double. Keep these checks independent of real credentials. On macOS or Linux with zip and unzip installed, `pnpm pack:mac` creates and checks a portable Mac folder from that same tarball. Only the application files are staged. The Mac launcher creates data on first start.
