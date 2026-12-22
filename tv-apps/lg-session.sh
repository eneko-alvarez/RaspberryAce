#!/bin/bash
# The part of the renewal that needs the TV on. Cron calls it every minute and
# it almost always leaves at once. tv-apps/install-lg.sh must have been run before.
# - Saves the TV's developer session code, once.
# - Every three weeks presses Extend in LG's own app, which is what updates the TV's
#   counter. That app shows for a few seconds and then ours opens, so it waits for the TV to be just
#   turned on; with less than five days left, any moment will do.
# With --now it presses Extend straight away.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
key="$here/../.local/tv-signing"
renew="$here/../scripts/renew-lg-devmode.py"
[ -s "$key/tv-mac" ] || exit 0
exec 9> "$key/session.lock"
flock -n 9 || exit 0

on_tv() { # commands from stdin, run with LG's tools; $tv is its address
  timeout 90 docker run --rm -i --network host -u "$(id -u):$(id -g)" -e HOME=/key -e TV="$tv" \
    -v "$key:/key" acestream-tv-apps sh -s
}

find_tv() {
  # The router may have given it another address: look for its network card. One ping
  # to each address of the home network makes it show up whatever it is playing.
  local net i address
  net=$(ip -4 route get 1.1.1.1 | grep -oE 'src [0-9.]+' | cut -d' ' -f2 | cut -d. -f1-3)
  for i in $(seq 1 254); do ping -c1 -W1 "$net.$i" > /dev/null 2>&1 & done
  wait || true
  for address in $(ip neigh | grep -iF "$(cat "$key/tv-mac")" | awk '{print $1}' | sort -u); do
    if timeout 2 bash -c "echo > /dev/tcp/$address/9922" 2> /dev/null; then echo "$address"; return; fi
  done
}

if [ ! -s "$key/devmode-token" ]; then
  tv=$(find_tv); [ -n "$tv" ] || exit 0
  on_tv <<'IN' || exit 0
umask 077
ares-setup-device --modify tv --info "host=$TV" > /dev/null
ares-novacom --device tv --run 'cat /var/luna/preferences/devmode_enabled' | grep -oE '[0-9a-zA-Z]{32,}' | head -1 > /key/devmode-token.new
[ -s /key/devmode-token.new ] && mv /key/devmode-token.new /key/devmode-token
IN
  echo "Código guardado desde $tv"
  "$renew"
fi

if [ "${1:-}" = --now ]; then when=any; else when=$("$renew" --when); fi
[ "$when" != never ] || exit 0
tv=$(find_tv)
# "Just turned on" means it was missing from the network for ten minutes until the last
# run. The TV's own uptime is no use: it keeps counting while the TV is off.
absent="$key/tv-absent"
if [ -z "$tv" ]; then
  [ -s "$absent" ] || date +%s > "$absent"
  touch "$absent"
  [ "${1:-}" != --now ] || echo 'La tele está apagada'
  exit 0
fi
since=''
if [ -n "$(find "$absent" -mmin -3 2> /dev/null)" ]; then since=$(cat "$absent"); fi
rm -f "$absent"
if [ "$when" = boot ]; then
  [ -n "$since" ] && [ $(($(date +%s) - since)) -ge 600 ] || exit 0
fi

"$renew" --pressing
on_tv <<'IN' || true
ares-setup-device --modify tv --info "host=$TV" > /dev/null
ares-launch --device tv com.palmdts.devmode -p '{"extend":true}'
sleep 5
# LG's app cannot be closed from here: leave ours on the screen instead of it.
ares-launch --device tv com.raspberryace.tv
IN
"$renew" --pressed
