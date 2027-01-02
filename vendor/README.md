# Vendored dependencies

## Friday Being

The personal build imports `@kinyo/being/client` from the same distribution as the CLI. The package contains native code, types and its pinned Harness SDK. The shared relay build excludes this dependency.

| Archive | SHA-256 |
| --- | --- |
| `kinyo-being-0.10.0-alpha.21.tgz` | `37ebb0ad520c6e5a6ae0c8b85d3e5aa475b8a72811c987ef7a92daabe708f094` |

Build the distribution with `pnpm pack:npm` in Friday Being. Update the archive, package reference, ignore exception, lockfile and digest together. Run Chat's type checks, coverage and both browser suites. With the same CLI on PATH, `CHECK_BEING_CLI=1 pnpm smoke:personal` compares complete provider requests in a temporary home against a local model double.

## Kinyo UI

The PWA vendors `@kinyo/ui` 2.0.0-dev.14 from `vendor/kinyo-ui-2.0.0-dev.14.tgz` (SHA-256 `6187157c1c20f70e4ddd3849305c4da4b6216d483292a6dfce9f46e6583d45a9`). The upstream release includes the P0 interaction/input/theme fixes and the P1 file-picker, bounds, lifecycle and semantics APIs, so the former dev.11 patch is removed.

After updating the archive, run the PWA type check, coverage suite and browser tests.
