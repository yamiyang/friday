#!/bin/bash
# Launch the packaged personal client without changing the global npm installation.
set -eu
cd "$(dirname "$0")"
if [[ "${0##*/}" == "Friday Chat Lab.command" ]]; then
  export PORT=8091 FRIDAY_CHAT_HOME="$PWD/.data"
fi
export FRIDAY_CHAT_HOME="${FRIDAY_CHAT_HOME:-$PWD/.data}"
port=${PORT:-8080}
if [[ $# = 0 && "$port" =~ ^[0-9]+$ ]] &&
   /usr/bin/curl --noproxy '*' -fsS --max-time 2 "http://localhost:$port/" 2>/dev/null |
   /usr/bin/grep -q '<meta name="friday-mode" content="personal">'; then
  exec /usr/bin/open "http://localhost:$port/"
fi

# Finder may launch Terminal without the user's nvm initialization.
for node in "$(command -v node || true)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.nvm/versions/node/*/bin/node; do
  if [[ -x "$node" ]] && "$node" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22 || a===22 && b>=18 ? 0 : 1)'; then
    exec "$node" app/dist/desktop.mjs "$@"
  fi
done
echo "请先安装 Node.js 22.18 或更高版本，再打开 Friday Chat。" >&2
exit 1
