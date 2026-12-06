#!/bin/bash
# Builds and (re)starts the Ming call sandbox. Settings come from .env (see .env.example).
# Usage: ./run.sh [call link]
#   Watch its screen:  http://localhost:6080/vnc.html?autoconnect=1&resize=scale
#   Control it:        curl -X POST 'localhost:7700/join?url=<call link>'   (see agent/src/control-server.js)
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] || { echo "Missing .env: copy .env.example to .env and fill it in." >&2; exit 1; }

docker build -q -t ming-call-sandbox . >/dev/null
docker rm -f ming-call-sandbox >/dev/null 2>&1 || true
# Host networking: inside the container, localhost:7880-7882 is the local LiveKit, which the
# agent joins calls through.
docker run -d --name ming-call-sandbox --network host --shm-size=2g \
  --env-file .env -e CALL_URL="${1:-}" \
  ming-call-sandbox
echo "Started. Logs: docker logs -f ming-call-sandbox"
