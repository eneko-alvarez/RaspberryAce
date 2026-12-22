#!/bin/bash
# Saves the TV's developer session code for scripts/renew-lg-devmode.py, once.
# Cron calls it every few minutes: it does nothing if the code is already saved or
# the TV is off. tv-apps/install-lg.sh must have been run before.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
key="$here/../.local/tv-signing"
[ -s "$key/devmode-token" ] && exit 0
[ -s "$key/tv-mac" ] || exit 0

# The router may have given the TV another address: look for its network card.
# One ping to each address of the home network makes it show up whatever it is playing.
net=$(ip -4 route get 1.1.1.1 | grep -oE 'src [0-9.]+' | cut -d' ' -f2 | cut -d. -f1-3)
for i in $(seq 1 254); do ping -c1 -W1 "$net.$i" > /dev/null 2>&1 & done
wait || true
for tv in $(ip neigh | grep -iF "$(cat "$key/tv-mac")" | awk '{print $1}' | sort -u); do
  timeout 2 bash -c "echo > /dev/tcp/$tv/9922" 2> /dev/null || continue
  timeout 60 docker run --rm -i --network host -u "$(id -u):$(id -g)" -e HOME=/key -e TV="$tv" \
    -v "$key:/key" acestream-tv-apps sh -s <<'IN' || continue
umask 077
ares-setup-device --modify tv --info "host=$TV" > /dev/null
ares-novacom --device tv --run 'cat /var/luna/preferences/devmode_enabled' | grep -oE '[0-9a-zA-Z]{32,}' | head -1 > /key/devmode-token.new
[ -s /key/devmode-token.new ] && mv /key/devmode-token.new /key/devmode-token
IN
  echo "Código guardado desde $tv"
  exec "$here/../scripts/renew-lg-devmode.py"
done
