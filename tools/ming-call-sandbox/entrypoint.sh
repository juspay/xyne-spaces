#!/bin/bash
# Boots the sandbox desktop, then hands over to the agent. The call's audio and video go
# through LiveKit tracks in the agent itself, so there is no sound card.
set -euo pipefail
mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
rm -f /tmp/.X99-lock

# Without host networking (e.g. in a Kata microVM), make localhost:<port> inside the sandbox reach
# the same port on FORWARD_HOST, so LIVEKIT_URL=ws://localhost:7880 keeps working.
#   FORWARD_HOST=192.168.5.2 FORWARD_TCP_PORTS="7880 7881" FORWARD_UDP_PORTS="7882"
if [ -n "${FORWARD_HOST:-}" ]; then
  for p in ${FORWARD_TCP_PORTS:-}; do socat "TCP-LISTEN:$p,bind=127.0.0.1,fork,reuseaddr" "TCP:$FORWARD_HOST:$p" & done
  for p in ${FORWARD_UDP_PORTS:-}; do socat "UDP-LISTEN:$p,bind=127.0.0.1,fork,reuseaddr" "UDP:$FORWARD_HOST:$p" & done
  echo "[sandbox] forwarding localhost tcp(${FORWARD_TCP_PORTS:-}) udp(${FORWARD_UDP_PORTS:-}) to $FORWARD_HOST"
fi

Xvfb :99 -screen 0 "${SCREEN_W}x${SCREEN_H}x24" -nolisten tcp &
for _ in $(seq 1 50); do xdpyinfo -display :99 >/dev/null 2>&1 && break; sleep 0.1; done
fluxbox >/dev/null 2>&1 &
(sleep 3; pkill xmessage) 2>/dev/null &

# Watch the desktop at http://localhost:${NOVNC_PORT}/vnc.html
x11vnc -display :99 -forever -shared -nopw -localhost -rfbport "${VNC_PORT:-5990}" -quiet >/dev/null 2>&1 &
# Listens on localhost only by default: noVNC has no password and can type and click.
websockify --web /usr/share/novnc "${NOVNC_HOST:-127.0.0.1}:${NOVNC_PORT:-6080}" "localhost:${VNC_PORT:-5990}" >/dev/null 2>&1 &

echo "[sandbox] desktop: http://localhost:${NOVNC_PORT:-6080}/vnc.html?autoconnect=1&resize=scale"
exec node /agent/src/main.js
