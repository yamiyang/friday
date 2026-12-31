# Friday Being dependency

The personal build imports `friday-being/client` from the same distribution as the CLI. The package contains native code, types and its pinned Agent SDK. The shared relay build excludes this dependency.

| Archive | SHA-256 |
| --- | --- |
| `friday-being-0.8.0-alpha.4.tgz` | `141cebd19df5ef139743862b75aff8560867f8b424f308aba02f6f2cf92a3f38` |

Build the distribution with `pnpm pack:cli` in Friday Being. Update the archive, package reference, ignore exception, lockfile and digest together. Run Chat's type checks, coverage and both browser suites. With the same CLI on PATH, `CHECK_BEING_CLI=1 pnpm smoke:personal` compares complete provider requests in a temporary home against a local model double.
