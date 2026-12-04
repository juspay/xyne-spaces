#!/bin/bash
# Recreates the dev LiveKit container with livekit-local.yaml, which carries media on the ports
# docker-compose.dev.yml publishes (7881/tcp, 7882/udp) and advertises them as 127.0.0.1.
# The stock docker/livekit.yaml uses UDP 50000-60000 at the container's own IP, which nothing
# publishes, so browsers fail with "PC manager is closed" and calls stay PENDING.
# Usage: ./up.sh   (COMPOSE_PROJECT_NAME defaults to xyne-spaces, the dev stack's project name)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
export LIVEKIT_LOCAL_CONFIG="$here/livekit-local.yaml"
docker compose -f "$repo/docker-compose.dev.yml" -f "$here/compose.override.yml" \
  -p "${COMPOSE_PROJECT_NAME:-xyne-spaces}" up -d --no-deps --force-recreate livekit
