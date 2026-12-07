#!/bin/bash
# Runs Claw's Kata sandbox stack in a Lima VM on this Mac, so the backend starts Ming the way it does
# in the cluster: @xyne/kata-sdk -> SandboxClaim -> a Kata microVM from kata-workspace-template,
# reached through the sandbox router. Safe to re-run. Needs an M3 or newer on macOS 15+ and Docker.
#
#   Lima VM (nested virtualization) ── k3s ── agent-sandbox controller, Claw's sandbox router
#                                        └── SandboxClaim -> Kata microVM (Claw's kata-workspace image) -> Ming
#
# Usage: tools/ming-call-sandbox/kata/up.sh   (prints the backend settings at the end; see kata/README.md)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
infra="$(cd "$here/../../../claw-deployments/kata-infra" && pwd)"
VM="${LIMA_VM:-ming-kata}"
ROUTER_PORT="${ROUTER_PORT:-18080}"
vm() { limactl shell "$VM" -- sudo "$@"; }
kc() { vm k3s kubectl "$@"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
fail() { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }

echo "1. Lima VM with Kata and k3s"
sysctl -n machdep.cpu.brand_string | grep -qE "Apple M([3-9]|[1-9][0-9])" || fail "needs an M3 or newer (nested virtualization)"
command -v limactl >/dev/null || brew install lima >/dev/null
case "$(limactl list --format '{{.Status}}' "$VM" 2>/dev/null || true)" in
  Running) ;;
  Stopped) limactl start --tty=false "$VM" >/dev/null 2>&1 ;;
  *)       echo "  creating the VM (a few minutes)…"; limactl start --name="$VM" --tty=false "$here/lima.yaml" >/dev/null 2>&1 ;;
esac
vm bash -s < "$here/vm-setup.sh"

echo "2. Claw's sandbox stack (claw-deployments/kata-infra)"
# The agent-sandbox controller and its CRDs, as 00-install.sh installs them.
for m in manifest extensions; do
  kc apply -f "https://github.com/kubernetes-sigs/agent-sandbox/releases/download/v0.3.10/$m.yaml" >/dev/null
done
kc rollout status deployment/agent-sandbox-controller -n agent-sandbox-system --timeout=180s >/dev/null
ok "agent-sandbox controller"
kc create namespace xyne-apps --dry-run=client -o yaml | kc apply -f - >/dev/null
# Claw's images, built from source and imported (the cluster pulls them from a registry). The
# workspace Dockerfile fetches code-server's amd64 package; this VM is arm64, so it gets arm64's.
docker image inspect xyne-sandbox-router:local >/dev/null 2>&1 \
  || docker build -q -t xyne-sandbox-router:local "$infra/sandbox-router-ws" >/dev/null
docker image inspect kata-workspace:local >/dev/null 2>&1 || { echo "  building kata-workspace (a while)…"
  sed 's/_amd64\.deb/_arm64.deb/' "$infra/agent-workspace/Dockerfile" \
    | docker build -q -t kata-workspace:local -f - "$infra/agent-workspace" >/dev/null; }
for name in xyne-sandbox-router kata-workspace; do
  vm k3s ctr images ls -q | grep -q "/$name:local$" || docker save "$name:local" | vm k3s ctr images import - >/dev/null
done
ok "images imported"
# 01-sandbox-router.yaml, with the router production runs (xyne-sandbox-router, from sandbox-router-ws).
perl -pe 's#image: .*sandbox-router.*#image: docker.io/library/xyne-sandbox-router:local\n          imagePullPolicy: Never#' \
  "$infra/01-sandbox-router.yaml" | kc apply -f - >/dev/null
kc apply -f - < "$here/sandbox-template.yaml" >/dev/null
# The controller gives every sandbox a NetworkPolicy that blocks private addresses, as in the cluster,
# so Ming there must reach LiveKit at a public one. Here LiveKit is on this Mac: allow its ports only
# (policies add up, so this opens nothing else).
lan="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
[ -n "$lan" ] || fail "no LAN IP (en0/en1): LiveKit needs an address both your browser and the sandbox reach"
kc apply -f - >/dev/null <<EOF
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: sandbox-to-local-livekit, namespace: xyne-apps }
spec:
  podSelector:
    matchExpressions: [{ key: agents.x-k8s.io/sandbox-template-ref-hash, operator: Exists }]
  policyTypes: [Egress]
  egress:
    - to: [{ ipBlock: { cidr: $lan/32 } }]
      ports: [{ port: 7880, protocol: TCP }, { port: 7881, protocol: TCP }, { port: 7882, protocol: UDP }]
EOF
kc rollout status deployment/sandbox-router -n xyne-apps --timeout=120s >/dev/null
ok "sandbox router, kata-workspace-template, and egress to LiveKit at $lan"

echo "3. Reaching it from this Mac"
# The router on the VM's localhost, which Lima forwards to the Mac's; the API server (6443) already is.
ip="$(kc get svc sandbox-router-svc -n xyne-apps -o jsonpath='{.spec.clusterIP}')"
vm systemctl stop ming-router-fwd 2>/dev/null || true
vm systemctl reset-failed ming-router-fwd 2>/dev/null || true
vm systemd-run --unit ming-router-fwd --quiet socat "TCP-LISTEN:$ROUTER_PORT,bind=127.0.0.1,fork,reuseaddr" "TCP:$ip:8080"
kubeconfig="$HOME/.lima/$VM/kubeconfig.yaml"
vm cat /etc/rancher/k3s/k3s.yaml > "$kubeconfig"
for _ in $(seq 1 30); do curl -fs -m 2 "http://localhost:$ROUTER_PORT/healthz" >/dev/null && break; sleep 1; done
curl -fs -m 2 "http://localhost:$ROUTER_PORT/healthz" >/dev/null || fail "the router isn't answering on localhost:$ROUTER_PORT"
ok "router on http://localhost:$ROUTER_PORT, kubeconfig at $kubeconfig"

cat <<EOF

Done. In the backend's .env.local, instead of VOICE_AGENT_SANDBOX_URL (then restart the backend):
  KATA_ROUTER_URL=http://localhost:$ROUTER_PORT
  KUBECONFIG=$kubeconfig
  VOICE_AGENT_DIR=$(cd "$here/.." && pwd)/agent
  VOICE_AGENT_LIVEKIT_URL=ws://$lan:7880
  MING_HOST=<the Ming server, host:port>
LiveKit must advertise an address the sandbox can reach as well as your browser (this Mac's LAN IP):
  LIVEKIT_NODE_IP=$lan $(cd "$here/.." && pwd)/livekit/up.sh
Every new call then gets a Kata microVM; watch: limactl shell $VM -- sudo k3s kubectl get sandboxes,pods -n xyne-apps
EOF
