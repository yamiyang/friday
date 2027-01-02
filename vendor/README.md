# Vendored dependencies

## Friday Being

The personal build imports `@kinyo/being/client` from the same distribution as the CLI. The package contains native code, types and its pinned Harness SDK. The shared relay build excludes this dependency.

| Archive | SHA-256 |
| --- | --- |
| `kinyo-being-0.10.0-alpha.21.tgz` | `37ebb0ad520c6e5a6ae0c8b85d3e5aa475b8a72811c987ef7a92daabe708f094` |

Build the distribution with `pnpm pack:npm` in Friday Being. Update the archive, package reference, ignore exception, lockfile and digest together. Run Chat's type checks, coverage and both browser suites. With the same CLI on PATH, `CHECK_BEING_CLI=1 pnpm smoke:personal` compares complete provider requests in a temporary home against a local model double.

## Kinyo UI

The PWA vendors `@kinyo/ui` 2.0.0-dev.18 from `vendor/kinyo-ui-2.0.0-dev.18.tgz` (SHA-256 `e7e672f083c0193c038688f4192ac8b7a32c2ae0d9844fcccd99d58f870bab2d`). The upstream release includes the P0/P1/P2/P3/P4 fixes plus P5-A transform/transition and P5-B virtual-list guidance, so the former dev.11 patch is removed.

After updating the archive, run the PWA type check, coverage suite and browser tests.
