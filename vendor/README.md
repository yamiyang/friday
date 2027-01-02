# Vendored dependencies

## Friday Being

The personal build imports `@kinyo/being/client` from the same distribution as the CLI. The package contains native code, types and its pinned Harness SDK. The shared relay build excludes this dependency.

| Archive | SHA-256 |
| --- | --- |
| `kinyo-being-0.10.0-alpha.14.tgz` | `64e7c304b8a2e1f6fe5962c57e419a34db964da135925db1766bf84cbd575027` |

Build the distribution with `pnpm pack:npm` in Friday Being. Update the archive, package reference, ignore exception, lockfile and digest together. Run Chat's type checks, coverage and both browser suites. With the same CLI on PATH, `CHECK_BEING_CLI=1 pnpm smoke:personal` compares complete provider requests in a temporary home against a local model double.

## Kinyo UI

The PWA vendors `@kinyo/ui` 2.0.0-dev.13 from `vendor/kinyo-ui-2.0.0-dev.13.tgz` (SHA-256 `9f298bb1b4b430327b0241d6114dd7dc748775f99f6208e2995ddef42a483ba5`). The upstream release includes `Theme.fieldChrome`, typography tiers, standards colors and `UnreadBadge`, so the former dev.11 patch is removed.

After updating the archive, run the PWA type check, coverage suite and browser tests.
