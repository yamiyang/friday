#!/usr/bin/env bash
# Exercise the relocatable client from a path containing whitespace.
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
title="Friday Chat"
if [[ "${1:-}" == "--lab" ]]; then title="Friday Chat Lab"; fi
unzip -q ".release/${title// /-}-Mac.zip" -d "$scratch"
cd "$scratch/$title"
test -x "$title.command"
test -f app/apps/pwa/dist/index.html
test -f app/dist/desktop.mjs
test ! -e .data
"./$title.command" --help | grep -F -- '--no-open'

# Confirm Finder launches the preview on a separate origin and data directory
# even if the caller has a regular installation configured in the environment.
if [[ "${1:-}" == "--lab" ]]; then
  mkdir "$scratch/bin"
  cat > "$scratch/bin/node" <<'SH'
#!/bin/bash
if [[ "$1" == "-e" ]]; then exit 0; fi
set -eu
test "$PORT" = 8091
test "$FRIDAY_CHAT_HOME" = "$PWD/.data"
test "$1" = app/dist/desktop.mjs
SH
  chmod +x "$scratch/bin/node"
  PATH="$scratch/bin:$PATH" FRIDAY_CHAT_HOME="$scratch/production" PORT=8080 "./$title.command" --no-open
fi
