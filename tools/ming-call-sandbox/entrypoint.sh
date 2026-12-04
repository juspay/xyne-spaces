#!/bin/bash
# Boots the sandbox desktop and sound card, then hands over to the agent.
set -euo pipefail
mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
rm -f /tmp/.X99-lock

# Without host networking (e.g. in a Kata microVM), make localhost:<port> inside the sandbox reach
# the same port on FORWARD_HOST, so the dashboard's built-in localhost URLs keep working.
#   FORWARD_HOST=192.168.5.2 FORWARD_TCP_PORTS="5173 3001 4848 7880 7881" FORWARD_UDP_PORTS="7882"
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

# Sound card. Chromium plays the call into "call_out" (the bot listens to its
# monitor); Ming's voice goes into "ming_out", whose monitor is the mic
# Chromium sends to the call. Keeping them apart means Ming never hears itself.
pulseaudio -D --exit-idle-time=-1 --log-target=stderr --log-level=error
for _ in $(seq 1 50); do pactl info >/dev/null 2>&1 && break; sleep 0.1; done
pactl load-module module-null-sink sink_name=call_out sink_properties=device.description=CallSpeaker >/dev/null
pactl load-module module-null-sink sink_name=ming_out sink_properties=device.description=MingVoice >/dev/null
pactl load-module module-remap-source master=ming_out.monitor source_name=ming_mic source_properties=device.description=MingMic >/dev/null
pactl set-default-sink call_out
pactl set-default-source ming_mic

echo "[sandbox] desktop: http://localhost:${NOVNC_PORT:-6080}/vnc.html?autoconnect=1&resize=scale"
exec node /agent/src/main.js
