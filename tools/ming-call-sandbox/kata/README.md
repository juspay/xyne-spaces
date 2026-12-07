# Ming in Claw's Kata sandboxes, on a Mac

Runs Claw's sandbox stack locally, so the backend starts Ming exactly as it would in the cluster:
`@xyne/kata-sdk` creates a `SandboxClaim` from `kata-workspace-template`, the agent-sandbox
controller boots a **Kata microVM** from Claw's `kata-workspace` image, and the backend copies the
agent in and starts it through Claw's **sandbox router**.

```
Mac: backend ── kata-sdk ──► k8s API (6443) ┐
             └── files, commands ─► router (localhost:18080) ┐
Lima VM (nested virtualization) ── k3s ── agent-sandbox controller, sandbox router
                                     └── SandboxClaim ─► Kata microVM (kata-workspace) ─► Ming ─► LiveKit on the Mac
```

Needs an Apple **M3 or newer** on macOS 15+ (nested virtualization) and Docker.

## Use it

```bash
tools/ming-call-sandbox/kata/up.sh      # VM, Kata, k3s, Claw's stack (the first run builds images: ~15 min)
```

It ends by printing what to set:

- in the backend's `.env.local`, instead of `VOICE_AGENT_SANDBOX_URL`: `KATA_ROUTER_URL`,
  `KUBECONFIG`, `VOICE_AGENT_DIR`, `VOICE_AGENT_LIVEKIT_URL` and `MING_HOST` (plus
  `LOCAL_DISABLE_CALL_E2EE=true` as for local development), then restart the backend;
- `LIVEKIT_NODE_IP=<this Mac's LAN IP> livekit/up.sh`: LiveKit then advertises an address both your
  browser and the microVM can reach (`127.0.0.1` is the microVM itself).

Start a call: in about 45 s (microVM boot, copying the agent in, `npm install`) Ming joins. Watch it:

```bash
limactl shell ming-kata -- sudo k3s kubectl get sandboxclaims,sandboxes,pods -n xyne-apps
```

When the call ends, or Ming leaves an empty call, the backend deletes the claim and the microVM goes.
Stop the VM with `limactl stop ming-kata`.

## What's Claw's and what's local

| Piece | Here | In the cluster |
|---|---|---|
| agent-sandbox controller, CRDs | the same release (`claw-deployments/kata-infra/00-install.sh`) | same |
| Sandbox router | `xyne-sandbox-router` built from `sandbox-router-ws`, deployed with `01-sandbox-router.yaml` | same image, from the registry |
| `kata-workspace-template` | `sandbox-template.yaml`: Claw's template with a local image, no GKE node pool, 2 GB not 5 | `02-sandbox-template.yaml` |
| `kata-workspace` image | built from `agent-workspace`, with code-server's arm64 package (the Dockerfile fetches amd64's) | from the registry |
| Kata | 4.1.0 (Claw's version) in a Lima VM, `kata-qemu` RuntimeClass (`vm-setup.sh`) | kata-deploy on GKE nodes |
| Sandbox egress | the controller's NetworkPolicy (private addresses blocked), plus `sandbox-to-local-livekit` allowing only this Mac's LiveKit ports | the controller's NetworkPolicy |

**The egress rule matters for the cluster:** the agent-sandbox controller gives every sandbox a
NetworkPolicy that blocks `10/8`, `172.16/12`, `192.168/16` and `169.254/16`. So in the cluster,
Ming's sandbox reaches LiveKit and the Ming server only at **public** addresses.

## Making Kata work under Apple's nested virtualization

Found by testing on an M4 Pro; `vm-setup.sh` applies all of them.

| Problem | Symptom | Setting |
|---|---|---|
| QEMU rejects `pmu=off` on Apple's virtual CPU | VM exits at once (`host-arm-cpu.pmu not found`) | `cpu_features = ""` |
| The emulated GIC ITS loses MSI interrupts | guest hangs on disk I/O, agent never answers | kernel `pci=nomsi` |
| Booting through UEFI firmware (AAVMF) | ~40% of starts hang ("timed out connecting to vsock") | `firmware = ""` (direct kernel boot) |
| Nested stage-2 page faults cost ~0.5 ms per 4 KB page | everything ~100x slower | `enable_hugepages = true` + `vm.nr_hugepages` |
| Network cards can't be hot-plugged on this ARM setup | "netlink: No such device" | use Kubernetes: the pod network exists before the VM boots |

## Known gaps

- One call at a time: a microVM takes 3 GB plus the pod's 2 GB of the VM's 7 GB of huge pages.
- `kubectl logs` / `exec` time out (the API server can't reach the kubelet inside Lima); read logs
  with `limactl shell ming-kata -- sudo k3s crictl logs <container>` instead.
- The microVM reaches the Ming server through your Mac, so the VPN has to route the VM's traffic too.
- Lima's DNS answers AAAA queries slowly, so `vm-setup.sh` has CoreDNS answer them itself (the VM
  has no IPv6). After the Mac's network drops, CoreDNS can take a minute to recover; re-run `up.sh`.
