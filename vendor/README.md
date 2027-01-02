# Vendored dependencies

## Friday Being

The personal build imports `@kinyo/being/client` from the same distribution as the CLI. The package contains native code, types and its pinned Harness SDK. The shared relay build excludes this dependency.

| Archive | SHA-256 |
| --- | --- |
| `kinyo-being-0.10.0-alpha.28.tgz` | `33e4128bc89459eae2166cdc03a2bf08327bc7f1ec0a81e116aec54552bf42e2` |

Build the distribution with `pnpm pack:npm` in Friday Being. Update the archive, package reference, ignore exception, lockfile and digest together. Run Chat's type checks, coverage and both browser suites. With the same CLI on PATH, `CHECK_BEING_CLI=1 pnpm smoke:personal` compares complete provider requests in a temporary home against a local model double.

## Kinyo UI

The PWA vendors `@kinyo/ui` 2.0.0-dev.19 from `vendor/kinyo-ui-2.0.0-dev.19.tgz` (SHA-256 `dcfef9ecc1bba66cf7e9009a42542fa32320e231155a7a942be238b6e63ba1a2`). The upstream release includes the P0-P4 fixes, P5-A transform/transition and P5-C virtual-list pinned/estimate/selection support, so the former dev.11 patch is removed.

After updating the archive, run the PWA type check, coverage suite and browser tests.
