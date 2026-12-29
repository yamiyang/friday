#!/usr/bin/env bash
# Package the same verified, credential-free payload used by npm.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
cd "$scratch"
tar -xzf "$root/.release/friday-chat.tgz"
title="Friday Chat"
if [[ "${1:-}" == "--lab" ]]; then title="Friday Chat Lab"; fi
mkdir "$title"
mv package "$title/app"
cp "$root/scripts/Friday Chat.command" "$title/$title.command"
chmod 755 "$title/$title.command"
zip -qr -X client.zip "$title"
mv client.zip "$root/.release/${title// /-}-Mac.zip"
