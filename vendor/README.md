# Friday Being dependency

The personal build imports `friday-being/client` from the same distribution as the CLI. The package contains native code, types and its pinned Agent SDK. The shared relay build excludes this dependency.

| Archive | SHA-256 |
| --- | --- |
| `friday-being-0.8.0-alpha.2.tgz` | `fc95c7c746a57bc691744377ea5039927983c80fc1273cc5469a62ca0ddb5808` |

Build the distribution with `pnpm pack:cli` in Friday Being. Update the archive, package reference, ignore exception, lockfile and digest together. Run Chat's type checks, coverage and both browser suites. With the same CLI on PATH, `CHECK_BEING_CLI=1 pnpm smoke:personal` compares complete provider requests in a temporary home against a local model double.

## Muser

The PWA uses [Muser](https://github.com/yamiyang/muser/tree/86243ae5cc7d2c05e66a6dd79a2a31b60b813d6d) core from commit `86243ae5cc7d2c05e66a6dd79a2a31b60b813d6d` (ISC, ymssx). The local archive keeps builds independent of a sibling checkout.

| Archive | SHA-256 |
| --- | --- |
| `muser-2.0.0-dev.6.tgz` | `50a32a234eeb5fd5078a22eda9772a09b00ecb4a840ffe3a8b65349cac9fe250` |

Run `npm ci`, `npm run build` and `npm pack` at that revision. Update the tarball, PWA dependency, ignore exception, lockfile and checksum together. Run the [visual comparison](../docs/development.md#comparing-muser-with-the-previous-ui) when changing renderers.

The [Friday Canvas host](../apps/pwa/src/canvas/reconciler.ts) adapts the mutation-mode host configuration from [Muser React](https://github.com/yamiyang/muser/blob/86243ae5cc7d2c05e66a6dd79a2a31b60b813d6d/packages/muser-react/src/reconciler.ts) (ISC, YAMI). The Friday tree, layout, drawing and input handling live in the PWA.
