#!/bin/bash
# Builds the image, loads it into k3s in the Lima VM, and (re)starts the bot in a Kata microVM.
# Afterwards the control API and the screen viewer are on the Mac's localhost:7700 and :6080,
# exactly like the Docker setup, so autojoin.sh works unchanged.
# Prerequisites: kata/README.md (Lima VM, Kata, k3s). Stop the Docker bot first (it uses the same ports).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
VM="${LIMA_VM:-ming-kata}"
vm() { limactl shell "$VM" -- sudo "$@"; }
[ -f "$here/../.env" ] || { echo "Missing ../.env: run ../setup.sh first." >&2; exit 1; }

echo "Building and importing the image…"
docker build -q -t ming-call-sandbox "$here/.." >/dev/null
docker save ming-call-sandbox:latest | vm k3s ctr images import - >/dev/null

echo "Starting the pod…"
# Settings as a Secret, straight from .env (the bot doesn't need DATABASE_URL; that's for autojoin.sh).
grep -E '^[A-Z_]+=' "$here/../.env" | grep -v '^DATABASE_URL=' \
  | vm k3s kubectl create secret generic ming-bot-env --from-env-file=/dev/stdin --dry-run=client -o yaml \
  | vm k3s kubectl apply -f - >/dev/null
vm k3s kubectl delete pod ming-bot --ignore-not-found --wait=true >/dev/null
vm k3s kubectl apply -f - < "$here/ming-bot.yaml" >/dev/null
vm k3s kubectl wait --for=condition=Ready pod/ming-bot --timeout=240s >/dev/null

# Forward the VM's localhost:7700/6080 to the Service; Lima then forwards those to the Mac.
ip="$(vm k3s kubectl get svc ming-bot -o jsonpath='{.spec.clusterIP}')"
for port in 7700 6080; do
  vm systemctl stop "ming-bot-fwd-$port" 2>/dev/null || true
  vm systemctl reset-failed "ming-bot-fwd-$port" 2>/dev/null || true   # forget a previous run's unit
  vm systemd-run --unit "ming-bot-fwd-$port" --quiet socat "TCP-LISTEN:$port,bind=127.0.0.1,fork,reuseaddr" "TCP:$ip:$port"
done
echo "Ready: control API http://localhost:7700, screen http://localhost:6080/vnc.html?autoconnect=1&resize=scale"
