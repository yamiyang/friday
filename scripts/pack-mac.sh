#!/usr/bin/env bash
# Package the same verified, credential-free payload used by npm.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
cd "$scratch"
tar -xzf "$root/.release/friday-chat.tgz"
mkdir "Friday Chat"
mv package "Friday Chat/app"
cp "$root/scripts/Friday Chat.command" "Friday Chat/Friday Chat.command"
chmod 755 "Friday Chat/Friday Chat.command"
zip -qr -X client.zip 'Friday Chat'
mv client.zip "$root/.release/Friday-Chat-Mac.zip"
