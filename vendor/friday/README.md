# Friday Agent dependency

This directory pins the TypeScript sources of the [Friday Agent SDK](https://github.com/yamiyang/friday/tree/7c142d7923f59c7a8fe9ed7b3a9f3ac3cc50479d/packages) at commit `7c142d7923f59c7a8fe9ed7b3a9f3ac3cc50479d`. It includes the dependency closure of @friday/agent, with workspace package manifests pointing at TypeScript sources for esbuild. It excludes the CLI, project history and credentials.

To update, compare each package's src directory against the selected upstream revision, refresh dependency manifests and the lockfile, then run the gateway, browser and upstream SDK tests. Keep provider or runtime changes in the upstream repository.
