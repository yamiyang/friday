# Friday Being dependency

The personal build imports `friday-being/client` from the same distribution as the CLI. The package contains native code, types and its pinned Agent SDK. The shared relay build excludes this dependency.

| Archive | SHA-256 |
| --- | --- |
| `friday-being-0.8.0-alpha.1.tgz` | `4dde582a94c4cf0677916f2f6c0568b982b26db8f1e772f57147fe6699b0d0a4` |

Build the distribution with `pnpm pack:cli` in Friday Being. Update the archive, package reference, ignore exception, lockfile and digest together. Run Chat's type checks, coverage and both browser suites. With the same CLI on PATH, `CHECK_BEING_CLI=1 pnpm smoke:personal` compares complete provider requests in a temporary home against a local model double.
