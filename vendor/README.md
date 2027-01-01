# Vendored dependencies

## Friday Being

The personal build imports `friday-being/client` from the same distribution as the CLI. The package contains native code, types and its pinned Harness SDK. The shared relay build excludes this dependency.

| Archive | SHA-256 |
| --- | --- |
| `friday-being-0.10.0-alpha.3.tgz` | `08acc0b727eea9ab0f26103892aa7a82880ea2176363fbbca282bc20981b768e` |

Build the distribution with `pnpm pack:cli` in Friday Being. Update the archive, package reference, ignore exception, lockfile and digest together. Run Chat's type checks, coverage and both browser suites. With the same CLI on PATH, `CHECK_BEING_CLI=1 pnpm smoke:personal` compares complete provider requests in a temporary home against a local model double.

## Motmot

The interface uses Motmot packages that are not on npm yet. They were built from [yamiyang/motmot](https://github.com/yamiyang/motmot) at `2392ba920d8cbca0bf650e05380ac3071d0f072b`. The checkout pins [motmot-ui](https://github.com/yamiyang/motmot-ui) at `ddefc4cd5701c4dcc31af3a474eac70d5263909b`. The digests match the handoff archives.

| Archive | SHA-256 |
| --- | --- |
| `motmot-2.0.0-dev.8-2392ba9.tgz` | `fc8a89ab29c2e10d93d9501237589187e20e9031b4fda58bf7d133b0e40a8380` |
| `motmot-layout-2.0.0-dev.0.tgz` | `2b4a3e5e75efcd1a5b8faa83f559e46a229577c40714e28b9fb96213bd0745eb` |
| `motmot-text-2.0.0-dev.0.tgz` | `1fb2656d0c80051077df29b0a2c36520079d3ef9cbf1d73e94e0c40e4d8f0e31` |
| `motmot-ui-2.0.0-dev.1-ddefc4c.tgz` | `6271cc26e0c212c0f9e61ffa4aa0d7c3bf0aefbf6e0174cc0f384a48a29ab95e` |


The workspace applies a small Motmot UI patch so the chat composer can omit its background and outline while keeping the native caret and selection. Remove the patch entry when the upstream package supports this option.

Once the packages are published, replace the four `file:` references in `apps/pwa/package.json` with exact versions, delete the archives and the `.gitignore` exception, then run `pnpm install`. Run the type checks, coverage and both browser suites.
