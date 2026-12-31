# Vendored dependencies

## Friday Being

The personal build imports `friday-being/client` from the same distribution as the CLI. The package contains native code, types and its pinned Agent SDK. The shared relay build excludes this dependency.

| Archive | SHA-256 |
| --- | --- |
| `friday-being-0.8.0-alpha.13.tgz` | `da263bd44ee34c99f960f7911c8fd2cd15e2011b9e703617d0c72656e761eea8` |

Build the distribution with `pnpm pack:cli` in Friday Being. Update the archive, package reference, ignore exception, lockfile and digest together. Run Chat's type checks, coverage and both browser suites. With the same CLI on PATH, `CHECK_BEING_CLI=1 pnpm smoke:personal` compares complete provider requests in a temporary home against a local model double.

## Motmot

The interface uses Motmot packages that are not on npm yet. They were built from [yamiyang/motmot](https://github.com/yamiyang/motmot) at `cc1bec042f3860e57a4d16551829ee99e126af0a`. The digests match the archives bundled with its official starter.

| Archive | SHA-256 |
| --- | --- |
| `motmot-2.0.0-dev.8.tgz` | `30cbd3b4045f784f995144659249b3becef97022bc18e6756df193e18854ea4b` |
| `motmot-layout-2.0.0-dev.0.tgz` | `2b4a3e5e75efcd1a5b8faa83f559e46a229577c40714e28b9fb96213bd0745eb` |
| `motmot-text-2.0.0-dev.0.tgz` | `1fb2656d0c80051077df29b0a2c36520079d3ef9cbf1d73e94e0c40e4d8f0e31` |
| `motmot-ui-2.0.0-dev.1.tgz` | `ac219bbed0f1c7051dbbcc5303ae6f755c02e1e03521636480b66a5a8a387c73` |

`patches/motmot-layout.patch` rounds every box to whole pixels. Motmot copies each box as a bitmap, and a fractional width resamples it and blurs the text. pnpm applies the patch on install. Drop it, and its entry in `pnpm-workspace.yaml`, once Motmot does this itself.

Once the packages are published, replace the four `file:` references in `apps/pwa/package.json` with exact versions, delete the archives and the `.gitignore` exception, then run `pnpm install`. Run the type checks, coverage and both browser suites.
