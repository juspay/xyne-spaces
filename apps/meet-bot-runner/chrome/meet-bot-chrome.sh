#!/bin/sh
# CHROME_PATH points here. Starts the real Chrome with the netlink shim preloaded
# (see netlink_groups_shim.c: without it, WebRTC finds no network under gVisor).
# Only Chrome and its child processes get the shim; node and the rest do not.
export LD_PRELOAD="/usr/local/lib/meet-bot/netlink_groups_shim.so${LD_PRELOAD:+:$LD_PRELOAD}"
exec /usr/local/bin/meet-bot-chrome-real "$@"
