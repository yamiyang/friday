# Vendored dependencies

## Friday Being

The personal build imports `@kinyo/being/client` from the same distribution as the CLI. The package contains native code, types and its pinned Harness SDK. The shared relay build excludes this dependency.

| Archive | SHA-256 |
| --- | --- |
| `kinyo-being-0.10.0-alpha.10.tgz` | `d2b50aefcdddce65f52b06c35dd62e071674fa43fa4a331452f0b7941100ff5a` |

Build the distribution with `pnpm pack:npm` in Friday Being. Update the archive, package reference, ignore exception, lockfile and digest together. Run Chat's type checks, coverage and both browser suites. With the same CLI on PATH, `CHECK_BEING_CLI=1 pnpm smoke:personal` compares complete provider requests in a temporary home against a local model double.

## Kinyo UI

The PWA pins [@kinyo/ui 2.0.0-dev.11](https://www.npmjs.com/package/@kinyo/ui/v/2.0.0-dev.11) from npm. The workspace patch adds `Theme.fieldChrome` so the composer can omit the editor background and outline while keeping the caret, selection and input handling. The patch is scoped to that exact version. Remove it after adopting an upstream release with equivalent styling.

Follow the [Kinyo migration guide](https://github.com/yamiyang/motmot-ui/blob/master/docs/migration.zh.md) for component and JSX APIs. After upgrading the package, run the PWA type check, full coverage suite and both packaged browser smoke tests.
