#!/usr/bin/env bash
# Exercise the relocatable client from a path containing whitespace.
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
unzip -q .release/Friday-Chat-Mac.zip -d "$scratch"
cd "$scratch/Friday Chat"
test -x "Friday Chat.command"
test -f app/apps/pwa/dist/index.html
test -f app/dist/desktop.mjs
test ! -e .data
"./Friday Chat.command" --help | grep -F -- '--no-open'
