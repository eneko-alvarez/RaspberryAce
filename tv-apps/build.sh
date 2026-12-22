#!/bin/bash
# Builds the TV apps in .local/tv-apps, which the web player serves at /apps/.
# Usage: tv-apps/build.sh http://<raspberry address>:8890 [another address...]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../.local/tv-apps"
key="$here/../.local/tv-signing"
[ $# -gt 0 ] || { sed -n 2,3p "$0"; exit 1; }
for server in "$@"; do
  [[ $server =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { echo "Dirección no válida: $server"; exit 1; }
done
mkdir -p "$out" "$key"
printf 'var SERVERS = [%s];\n' "$(printf "'%s'," "$@" | sed 's/,$//')" > "$out/servers.js"
docker build -q -t acestream-tv-apps "$here" > /dev/null
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$here:/src:ro" -v "$out:/out" -v "$key:/key" acestream-tv-apps
ls -l "$out"
