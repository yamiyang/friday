# Friday Agent dependency

This directory pins the TypeScript sources of the [Friday Agent SDK](https://github.com/yamiyang/friday/tree/66fd3fb0ed8ddbdad1c9cfd9251a129e6b2090c0/packages) at commit `66fd3fb0ed8ddbdad1c9cfd9251a129e6b2090c0`. It includes the dependency closure of @friday/agent, with workspace package manifests pointing at TypeScript sources for esbuild. It excludes the CLI, project history and credentials.

To update, compare each package's src directory against the selected upstream revision, refresh dependency manifests and the lockfile, then run the gateway, browser and upstream SDK tests. Keep provider or runtime changes in the upstream repository.
