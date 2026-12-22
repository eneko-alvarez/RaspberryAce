#!/bin/bash
# Installs the app on an LG television and opens it. The TV needs the "Developer
# Mode" app with Dev Mode and Key Server turned on; it shows the passphrase.
# Usage: tv-apps/install-lg.sh <tv address> <passphrase>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
local="$here/../.local"
[ $# -eq 2 ] || { sed -n 2,4p "$0"; exit 1; }
[ -f "$local/tv-apps/acestream-tv-lg.ipk" ] || { echo 'Primero: tv-apps/build.sh'; exit 1; }
mkdir -p "$local/tv-signing"
docker run --rm -i --network host -u "$(id -u):$(id -g)" -e HOME=/key -e TV="$1" -e PASS="$2" \
  -v "$local/tv-apps:/out:ro" -v "$local/tv-signing:/key" acestream-tv-apps sh -s <<'IN'
set -e
ares-setup-device --remove tv > /dev/null 2>&1 || true
ares-setup-device --add tv --info "host=$TV" --info port=9922 --info username=prisoner > /dev/null
ares-novacom --device tv --getkey --passphrase "$PASS"
ares-install --device tv /out/acestream-tv-lg.ipk
ares-launch --device tv com.raspberryace.tv
IN

# From here on scripts/renew-lg-devmode.py keeps the session alive.
ip neigh show "$1" | grep -oiE '([0-9a-f]{2}:){5}[0-9a-f]{2}' | head -1 > "$local/tv-signing/tv-mac"
rm -f "$local/tv-signing/devmode-token"
"$here/lg-session.sh"
