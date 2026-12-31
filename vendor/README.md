# Friday Being dependency

The personal build imports `friday-being/client` from the same distribution as the CLI. The package contains native code, types and its pinned Agent SDK. The shared relay build excludes this dependency.

| Archive | SHA-256 |
| --- | --- |
| `friday-being-0.8.0-alpha.6.tgz` | `eaa1d8bd0da0ae3789f6eddcbc2759da6716c9e5a4519e599a677a3c9e06d16c` |

Build the distribution with `pnpm pack:cli` in Friday Being. Update the archive, package reference, ignore exception, lockfile and digest together. Run Chat's type checks, coverage and both browser suites. With the same CLI on PATH, `CHECK_BEING_CLI=1 pnpm smoke:personal` compares complete provider requests in a temporary home against a local model double.
