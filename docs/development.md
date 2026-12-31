# Development

Use the Node and pnpm versions pinned at the repository root. Write a failing regression first, implement the smallest change that passes it and refactor under the full suite. Keep project documentation and code comments in English. Keep the original Chinese interface labels and reuse the existing Friday components.

- Run `pnpm dev:relay` and `pnpm dev` in separate terminals for local UI work. Vite proxies the relay path. Use a separate test service for remote browser flows.
- Run `pnpm typecheck`, `pnpm coverage`, `pnpm build` and `pnpm smoke` before submitting changes. Install the Playwright Chromium binary once. The browser suite starts its own loopback processes.
- Keep credentials, browser state and relay databases out of version control. Use local test providers only. Do not connect unit tests to live models.
- Keep drawing and hit testing on the same Muser surface. Update canvas/theme.ts and canvas/layout.ts together for geometry changes. Only stage.css ships in the client. The frozen CSS files under apps/pwa/test/reference describe the old UI for component tests. Preserve the existing layout, Markdown safety, keyboard, IME and encrypted draft tests.
- Treat the client, gateway and model as separate trust boundaries. Validate network input at each boundary. Bind decisions to a live session and action. Never render model or contact data as raw HTML.

Chat owns the PWA, relay, pairing, transport and conversation storage. The [pinned client](../vendor/README.md) owns compatibility with the native runtime. Keep the client dependency out of the shared server. The boundary tests inspect its bundle graph and guard against native policy and schema access in application code. The shared browser suite simulates an external service.

## Personal packaging

Use `pnpm desktop --no-open` after a build to exercise local settings. Use `pnpm pack:chat` to build and stage a self-contained npm tarball in .release. Run `pnpm smoke:personal` to install it under a disposable home, pair a real browser, write and read a native claim, restart the server and check isolation. With the matching CLI installed, `CHECK_BEING_CLI=1 pnpm smoke:personal` also checks the CLI directory and compares complete CLI and Chat requests to the same loopback provider double. Keep these checks independent of real credentials. On macOS or Linux with zip and unzip installed, `pnpm pack:mac` creates and checks a portable Mac folder from that same tarball. Only the application files are staged. The Mac launcher creates data on first start.

## Comparing Muser with the previous UI

Build the reference revision in a separate checkout with its own frozen lockfile. Keep its `apps/pwa/dist` folder outside the current checkout. The reference for the migration is `b23f7ca`.

```sh
pnpm build
pnpm exec playwright install chromium
node scripts/visual.mjs /path/to/reference/apps/pwa/dist /tmp/friday-visual
```

The runner serves both bundles from intercepted requests, with a disposable test identity, fixed time and mock history. It blocks service workers and intercepts the relay. Chromium renders 19 states under four viewport and theme combinations, including two touch viewports. Both builds use software rasterization, with animations, transitions and caret blinking disabled for still frames. The comparison checks every pixel without masks or color tolerance. It saves both PNGs and a difference map for any mismatch. Run both smoke suites separately to check streaming, encrypted conversations, permissions and recovery.


The candidate must expose a single visible Canvas in the app root. The Playwright adapter uses its region coordinates to drive real mouse and keyboard events. It reads drawn text and never calls component callbacks directly. Component tests with React DOM remain useful for state and transport contracts. The Canvas tests exercise the production host, painting, clipping, focus, clipboard, input composition and scroll restoration.

A passing coverage or browser flow run does not establish pixel equality. The visual command exits with a nonzero status on any changed pixel. Compare the before, after and diff images separately at both device pixel ratios.
