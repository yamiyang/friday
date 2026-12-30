# Friday Being dependency

This workspace pins Friday Being 0.6.0. The TypeScript sources mirror `packages/being/src` in the [Being project](https://github.com/yamiyang/friday-being). The workspace manifest exposes source files to esbuild and resolves the pinned `fridai-sdk` archive locally. The archive is the unmodified SDK from Being’s vendor directory.

To update, run the Being unit and independent checks, copy the complete source directory, align both package versions and update the archive and workspace lockfile if needed. Check the copied source against the upstream checkout. Run Chat type checks, coverage and both browser suites. Keep behavior changes in the upstream project.
