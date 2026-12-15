import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Document, isScalar, parseAllDocuments, visit } from "yaml";
import { BUILD_NOTE_ANNOTATION } from "./build-note.js";
import type { SandboxEnvironmentCluster, SandboxEnvironmentLists } from "./platform.js";
import { WORKSPACE_SERVER_PORT, allowedDomains, builderAllowedDomains, environmentNames, resolveRepos, type EnvironmentSettings } from "./settings.js";

/**
 * Settings in, deploy files out. Nothing here talks to a cluster, a git host
 * or any other service: the result is text a person reads, adds to the deploy
 * repo and applies by hand.
 *
 * What a set holds, under the environment's own folder:
 *  - k8s/<unit>/<namespace>/<Kind>.<name>.yaml: one object per file, laid out
 *    as the deploy repo lays its own out. The units are applied in this order:
 *    guardrails (the two network rules), bake (the disk and the builder Job)
 *    and, only after that Job has finished, golden (the snapshot of the disk,
 *    the boot script, the template, the warm pool).
 *  - the lines to add to the proxy's own two files, which every environment
 *    shares: its ports and its site lists.
 *  - notes for whoever applies it.
 *
 * How a file is built:
 *  - Each one is a fixed structure, written out by the YAML library. What a
 *    person typed can fill a value; it can never add a field or a second
 *    object (every file is read back and compared before it is returned).
 *  - The scripts are fixed text. What a person typed reaches them only as the
 *    value of a variable, never as part of the script.
 *  - Same settings and the same build note, same bytes. The set carries one
 *    fingerprint of everything it was made from, written into every file. The
 *    build note (signed outside, see requests.ts) is not part of it: a note can
 *    be renewed without changing what the environment is.
 *  - No Secret in any file. The builder fetches its repositories through the
 *    git gateway, which knows it by its pod's Job and the signed build note on
 *    that Job; nothing in the builder holds a git key.
 */

/** 3: one object per file in the deploy repo's own layout, HTTPS to the gateway, an egress class for each of the two pods. */
export const GENERATOR_VERSION = 3;
/** On every generated object and pod. */
export const ENVIRONMENT_LABEL = "xyne.ai/generated-environment";
/** On a generated builder's pod. */
export const BUILDER_LABEL = "xyne.ai/generated-builder";
export const FINGERPRINT_ANNOTATION = "xyne.ai/settings-fingerprint";
export const REQUEST_ANNOTATION = "xyne.ai/environment-request";
/** The snapshot's number. Written once: the snapshot file and the template take it from here. */
export const SNAPSHOT_NUMBER = 1;

const WORKSPACE_DIR = "/home/nixuser/workspace";
/** Where the gateway's CA certificate is mounted: the only certificate git trusts, in a builder and in a sandbox. */
export const GATEWAY_CA_DIR = "/etc/git-gateway-ca";
/** The npm registry itself, named when the cluster has no mirror: it beats any registry an image or a repository sets. */
export const NPM_REGISTRY = "https://registry.npmjs.org/";

/** The text files of a set. They are not added to the deploy repo: two are copied from, one is read. */
export const NOTES_FILE = "apply-notes.md";
export const PROXY_CONFIG_LINES_FILE = "proxy-config-lines.txt";
export const PROXY_SERVICE_LINES_FILE = "proxy-service-lines.txt";

export interface GeneratedFile {
  /** Path inside the download, e.g. "acme-web/k8s/golden/sandboxes/SandboxTemplate.acme-web-workspace-template.yaml". */
  path: string;
  content: string;
  sha256: string;
}

export interface GeneratedSet {
  fingerprint: string;
  generatorVersion: number;
  files: GeneratedFile[];
}

export interface GenerateInput {
  settings: EnvironmentSettings;
  lists: SandboxEnvironmentLists;
  cluster: SandboxEnvironmentCluster;
  requestId: string;
  /**
   * The first of this environment's two ports on the proxy: its sandboxes use it, its builder the next one
   * (see proxyPortsOf). null when it has no internet at all.
   */
  proxyPort: number | null;
  /**
   * The signed build note for this environment's builder Job (requests.ts signs it: at approval with
   * claw-auth's key, for a preview with a key no gateway holds). Written onto the Job as it is.
   */
  buildNote: string;
}

/** Thrown when a set cannot be generated; each problem is a line a person can act on. */
export class GenerationRefused extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join("; "));
    this.name = "GenerationRefused";
  }
}

/** The two proxy ports of an environment: one for its sandboxes, the next one for its builder. */
export const proxyPortsOf = (proxyPort: number): { sandbox: number; builder: number } => ({ sandbox: proxyPort, builder: proxyPort + 1 });

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

/** One value for everything a set is made from: the settings, the platform values and the generator's own version. */
export function settingsFingerprint(input: Omit<GenerateInput, "requestId" | "buildNote">): string {
  return sha256(
    JSON.stringify(
      canonical({ v: GENERATOR_VERSION, settings: input.settings, proxyPort: input.proxyPort, lists: input.lists, cluster: input.cluster }),
    ),
  );
}

// ── fixed script text ────────────────────────────────────────────────────────
// No value a person typed is ever put into these. The repository list, the
// folder names and the extra build commands arrive as variables.

/**
 * Runs first, alone. It holds no git key: every repository comes through the git
 * gateway, which serves this pod only while this step runs and only the
 * repositories on the build note of the pod's Job, and only to fetch.
 *
 * git here takes no setting from anywhere else: no system or user file, no
 * login of any kind, no redirect, no transport but https, no certificate but
 * one from the gateway's own CA (so it can only ever talk to the gateway), no
 * hook and no file-watch program. It never runs inside a folder a previous
 * build left on the disk: each listed folder is removed and cloned again. The
 * addresses arrive in BUILD_REPOS, one "folder|branch|address" line each, and
 * are all the gateway's.
 */
const CLONE_SCRIPT = `set -euo pipefail
export HOME=/tmp/clone-home
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
WORKSPACE=${WORKSPACE_DIR}
git_gw() {
  git -c credential.helper= -c http.followRedirects=false -c protocol.allow=never -c protocol.https.allow=always \\
    -c http.sslVerify=true -c http.sslCAInfo=${GATEWAY_CA_DIR}/ca.crt -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"
}
# Git never runs inside a folder an earlier build wrote to: that folder's own settings (a filter, a redirect) would
# run here. Every listed folder is removed and cloned again, from a folder the disk cannot reach.
mkdir -p "$HOME"
cd "$HOME"
while IFS='|' read -r folder branch url; do
  if [ -z "$folder" ]; then continue; fi
  case "$folder" in .|..|*/*) echo "FATAL: $folder is not a folder name"; exit 1 ;; esac
  echo "== $folder: cloning $branch =="
  # A new pod's network opens a moment after the pod starts, so the first try may find it closed.
  for wait in 2 4 8 16 0; do
    rm -rf -- "$WORKSPACE/$folder"
    if git_gw clone --depth=1 --template= -b "$branch" -- "$url" "$WORKSPACE/$folder"; then break; fi
    if [ "$wait" = 0 ]; then echo "FATAL: $folder could not be cloned"; exit 1; fi
    echo "   $folder: next try in $wait seconds"
    sleep "$wait"
  done
  echo "   $folder is at $(git_gw --git-dir="$WORKSPACE/$folder/.git" rev-parse --short HEAD)"
done <<REPOS
$BUILD_REPOS
REPOS
echo "== clone finished =="
`;

/**
 * Runs after the clone, with no git key. A step that fails stops the build, so
 * a broken disk is never snapshotted. Before and after its work it checks that
 * the disk holds the profile's folders and nothing else.
 */
const BUILD_SCRIPT = `set -euo pipefail
set +f
export USER=nixuser
export HOME=/home/nixuser
WORKSPACE=${WORKSPACE_DIR}
if [ -r "$HOME/.nix-profile/etc/profile.d/nix.sh" ]; then . "$HOME/.nix-profile/etc/profile.d/nix.sh"; fi
cd "$WORKSPACE"

only_listed_folders() {
  for entry in "$WORKSPACE"/*; do
    if [ ! -e "$entry" ] && [ ! -L "$entry" ]; then continue; fi
    name="\${entry##*/}"
    if [ "$name" = "lost+found" ]; then continue; fi
    case " $BUILD_FOLDERS " in
      *" $name "*) ;;
      *) echo "FATAL: $name is on this disk and is not on the profile's list"; exit 1 ;;
    esac
  done
  for name in $BUILD_FOLDERS; do
    if [ ! -d "$WORKSPACE/$name/.git" ]; then echo "FATAL: $name was not cloned"; exit 1; fi
  done
  for entry in "$WORKSPACE"/.[!.]* "$WORKSPACE"/..?*; do
    if [ ! -e "$entry" ] && [ ! -L "$entry" ]; then continue; fi
    if [ "\${entry##*/}" = ".git" ] || [ -e "$entry/.git" ]; then echo "FATAL: \${entry##*/} is a hidden repository on this disk"; exit 1; fi
  done
  if [ -e "$WORKSPACE/.ssh" ]; then echo "FATAL: an .ssh folder is on this disk"; exit 1; fi
  if find "$WORKSPACE" -maxdepth 2 \\( -name id_rsa -o -name id_dsa -o -name id_ecdsa -o -name id_ed25519 -o -name private_key \\) -print -quit | grep -q .; then
    echo "FATAL: a key file is on this disk"; exit 1
  fi
}

install_repo() {
  cd "$WORKSPACE/$1"
  if [ -f pnpm-lock.yaml ]; then
    if command -v pnpm >/dev/null 2>&1; then pnpm install --frozen-lockfile; else echo "SKIP $1: pnpm-lock.yaml found, pnpm is not in this image"; fi
  elif [ -f yarn.lock ]; then
    if command -v yarn >/dev/null 2>&1; then yarn install --frozen-lockfile; else echo "SKIP $1: yarn.lock found, yarn is not in this image"; fi
  elif [ -f package-lock.json ]; then
    if command -v npm >/dev/null 2>&1; then npm ci --no-audit --no-fund; else echo "SKIP $1: package-lock.json found, npm is not in this image"; fi
  fi
  if [ -f Gemfile.lock ]; then
    if command -v bundle >/dev/null 2>&1; then bundle install --jobs=4 --retry=2; else echo "SKIP $1: Gemfile.lock found, bundler is not in this image"; fi
  fi
  if [ -f Cargo.lock ]; then
    if command -v cargo >/dev/null 2>&1; then cargo fetch --locked; else echo "SKIP $1: Cargo.lock found, cargo is not in this image"; fi
  fi
  cd "$WORKSPACE"
}

echo "== only the profile's folders are on this disk =="
only_listed_folders
for name in $BUILD_FOLDERS; do
  echo "== install: $name =="
  install_repo "$name"
done
if [ -n "\${EXTRA_BUILD_COMMANDS:-}" ]; then
  echo "== extra build commands =="
  cd "$WORKSPACE/$BUILD_MAIN_FOLDER"
  bash -euo pipefail -c "$EXTRA_BUILD_COMMANDS"
  cd "$WORKSPACE"
fi
echo "== only the profile's folders are on this disk =="
only_listed_folders
sync
echo "== build finished =="
`;

/**
 * Sourced by the image's entrypoint at every start. Fixed text: a request's
 * boot steps are in its profile and are run by the runtime after the claim,
 * as for every other environment, so they are not repeated here.
 */
const BOOT_SCRIPT = `#!/bin/bash
set +e
WORKSPACE_DIR="${WORKSPACE_DIR}"
prebake_log "\${WORKSPACE_TEMPLATE:-sandbox} prebake start"
git config --global --add safe.directory '*' 2>/dev/null || true
# git: through git-gateway, no key in this sandbox. The gateway serves a
# sandbox only once the runtime has claimed it, so nothing is fetched here.
mkdir -p "$WORKSPACE_DIR/.cache/nix" "$WORKSPACE_DIR/.config/nix" "$HOME/.cache" "$HOME/.config"
[ -L "$HOME/.cache/nix"  ] || { rm -rf "$HOME/.cache/nix";  ln -s "$WORKSPACE_DIR/.cache/nix"  "$HOME/.cache/nix"; }
[ -L "$HOME/.config/nix" ] || { rm -rf "$HOME/.config/nix"; ln -s "$WORKSPACE_DIR/.config/nix" "$HOME/.config/nix"; }
prebake_log "\${WORKSPACE_TEMPLATE:-sandbox} prebake done"
touch /tmp/prebake-done
run_prebake() { :; }
`;

/** nix checks every package's signature and takes no setting from a repository's flake. */
const NIX_CONFIG = `experimental-features = nix-command flakes
require-sigs = true
substituters = https://cache.nixos.org
accept-flake-config = false
`;

// ── fixed structure ──────────────────────────────────────────────────────────

const CONTAINER_SECURITY = {
  runAsNonRoot: true,
  runAsUser: 1000,
  runAsGroup: 1000,
  privileged: false,
  allowPrivilegeEscalation: false,
  capabilities: { drop: ["ALL"] },
  seccompProfile: { type: "RuntimeDefault" },
};

/** The clone step's own size. Memory request = limit, as for the platform's sizes. */
const CLONE_RESOURCES = { requests: { cpu: "500m", memory: "2Gi", "ephemeral-storage": "1Gi" }, limits: { cpu: "2", memory: "2Gi", "ephemeral-storage": "1Gi" } };

type EnvVar = { name: string; value: string };

function header(input: GenerateInput, fingerprint: string): string {
  return [
    `# Generated by claw-auth for sandbox environment "${input.settings.name}" (request ${input.requestId}).`,
    `# Settings fingerprint: ${fingerprint}`,
    "# Do not edit. A changed file no longer matches the copy saved with the approved request.",
    "",
  ].join("\n");
}

/**
 * Kubernetes rewrites a variable's value before the container sees it: "$$" becomes "$" and "$(NAME)" is filled in.
 * This writes a value so that the container gets it exactly as it was typed and reviewed. A "$" right before a character
 * outside ASCII is doubled too: Kubernetes reads one byte after it, which cuts that character in half, and the container
 * then cannot be created.
 */
export const literalEnvValue = (value: string): string => value.replace(/\$(?=[$(\u0080-\uffff])/g, "$$$$");

/** Writes one object as one YAML document, then reads it back: the text must hold that object and nothing else. */
function yamlFile(head: string, doc: Record<string, unknown>): string {
  // kubectl reads YAML the 1.1 way, where a bare no, on, y or 1_000 is not text. Writing by the 1.1 rules puts such words in quotes.
  const written = new Document(doc, { version: "1.1" });
  // The deploy tool's own YAML reader refuses a block of text that starts with a tab: such text goes on one quoted line.
  // So does 0o17, which the 1.1 rules leave bare and the 1.2 rules read as a number.
  visit(written, (_key, node) => {
    if (isScalar(node) && typeof node.value === "string" && /[^\x20-\x7e\n]|^0o[0-7]+$/.test(node.value)) node.type = "QUOTE_DOUBLE";
  });
  const body = written.toString({ lineWidth: 0, doubleQuotedMinMultiLineLength: Number.MAX_SAFE_INTEGER });
  for (const version of ["1.1", "1.2"] as const) {
    const back = parseAllDocuments(body, { version });
    if (back.length !== 1 || back[0]!.errors.length > 0 || !isDeepStrictEqual(back[0]!.toJS(), doc)) {
      throw new GenerationRefused([`a generated ${String(doc["kind"])} did not read back as written`]);
    }
  }
  return head + body;
}

/** The builder file of an environment's set (the one file that holds the build note). */
export function isBuilderFile(path: string, env: string): boolean {
  return path.startsWith(`${env}/`) && path.endsWith(`/Job.${environmentNames(env).builder}.yaml`);
}

/** True for a file that is added to the deploy repo as it is; the others are notes and lines to copy. */
export function isDeployFile(path: string): boolean {
  return path.endsWith(".yaml");
}

/**
 * One environment class of the proxy's config: its port, and the sites that port may reach. The allow line repeats
 * the two things every request must be (CONNECT, to port 443), so it opens nothing more wherever it is pasted above
 * the last "deny all". "-n": a request for a bare address is not looked up and matched by its reverse name.
 */
function proxyClassLines(egressClass: string, port: number, domains: readonly string[]): string[] {
  const id = egressClass.replace(/-/g, "_");
  return [
    `http_port ${port} name=${egressClass}`,
    `acl tpl_${id} myportname ${egressClass}`,
    `acl dst_${id} dstdomain -n ${domains.join(" ")}`,
    `http_access allow CONNECT SSL_ports tpl_${id} dst_${id}`,
  ];
}

/** The whole set for one environment. Throws GenerationRefused when the platform cannot serve these settings. */
export function generateEnvironmentFiles(input: GenerateInput): GeneratedSet {
  const { settings, lists, cluster, requestId, proxyPort } = input;
  const env = settings.name;
  const names = environmentNames(env);
  const repos = resolveRepos(settings);
  const size = lists.resourceSizes[settings.resources];
  const image = cluster.images[settings.image];
  const sites = allowedDomains(settings, lists);
  const builderSites = builderAllowedDomains(settings, lists);
  const internet = builderSites.length > 0;

  const problems: string[] = [];
  if (!size) problems.push("resources: not on the list of CPU and memory sizes");
  if (!image) problems.push("image: not on the list of base images");
  if (!lists.diskSizes.includes(settings.diskSize)) problems.push("diskSize: not on the list of disk sizes");
  for (const repo of repos) {
    if (!cluster.gatewayGitHosts.includes(repo.host)) problems.push(`repos: the git gateway does not serve ${repo.host}, so a builder cannot fetch from it`);
  }
  if (internet && proxyPort === null) problems.push("internet: this environment has a site list but no proxy port");
  if (proxyPort !== null && (proxyPort < cluster.proxyPorts.from || proxyPortsOf(proxyPort).builder > cluster.proxyPorts.to)) {
    problems.push("internet: the proxy ports are outside the platform's range");
  }
  if (problems.length > 0 || !size || !image) throw new GenerationRefused([...new Set(problems)]);

  const fingerprint = settingsFingerprint(input);
  const head = header(input, fingerprint);
  const snapshot = `${names.snapshotPrefix}-v${SNAPSHOT_NUMBER}`;
  const { router, gitGateway, npmMirror, proxy } = cluster.services;
  const ports = proxyPort === null ? null : proxyPortsOf(proxyPort);

  const meta = (name: string, component: string) => ({
    name,
    namespace: cluster.namespace,
    labels: {
      "app.kubernetes.io/name": env,
      "app.kubernetes.io/component": component,
      "app.kubernetes.io/managed-by": "claw-auth",
      [ENVIRONMENT_LABEL]: env,
    },
    annotations: { [FINGERPRINT_ANNOTATION]: fingerprint, [REQUEST_ANNOTATION]: requestId },
  });

  // A pod has no DNS and calls the gateway, the proxy and the mirror by their fixed addresses; the proxy looks up
  // outside names. The one "nameserver" is the pod itself: Kubernetes wants one written down, and nothing answers there.
  const noDns = {
    dnsPolicy: "None",
    dnsConfig: { nameservers: ["127.0.0.1"], options: [{ name: "timeout", value: "1" }, { name: "attempts", value: "1" }] },
    hostAliases: [{ ip: "127.0.0.1", hostnames: ["localhost", "postgres", "redis"] }],
  };
  const scheduling = {
    runtimeClassName: cluster.runtimeClass,
    nodeSelector: cluster.scheduling.nodeSelector,
    tolerations: cluster.scheduling.tolerations,
  };

  // git: every address form of the hosts the gateway serves goes to the gateway, over HTTPS, under its own CA
  const gatewayBase = `https://${gitGateway.address}${gitGateway.port === 443 ? "" : `:${gitGateway.port}`}`;
  const gitRewrites = cluster.gatewayGitHosts.flatMap((host) =>
    [`git@${host}:`, `https://${host}/`, `ssh://git@${host}/`].map((from) => ({ key: `url.${gatewayBase}/${host}/.insteadOf`, value: from })),
  );
  const gitEnv: EnvVar[] = [
    { name: "GIT_SSL_CAINFO", value: `${GATEWAY_CA_DIR}/ca.crt` },
    { name: "GIT_CONFIG_COUNT", value: String(gitRewrites.length) },
    ...gitRewrites.flatMap(({ key, value }, index) => [
      { name: `GIT_CONFIG_KEY_${index}`, value: key },
      { name: `GIT_CONFIG_VALUE_${index}`, value },
    ]),
  ];
  const caVolume = { name: "git-gateway-ca", configMap: { name: cluster.gitGatewayCa.configMap, defaultMode: 0o444, items: [{ key: cluster.gitGatewayCa.key, path: "ca.crt" }] } };
  const caMount = { name: "git-gateway-ca", mountPath: GATEWAY_CA_DIR, readOnly: true };

  const noProxy = ["localhost", "127.0.0.1", "::1", gitGateway.address, ...(npmMirror ? [npmMirror.address] : [])].join(",");
  // Written AFTER a person's variables: in a pod the later one wins, so none of these can be replaced.
  const platformEnv = (port: number | null): EnvVar[] => [
    { name: "TERM", value: "xterm" },
    { name: "LANG", value: "C.UTF-8" },
    { name: "LC_ALL", value: "C.UTF-8" },
    { name: "NPM_CONFIG_REGISTRY", value: npmMirror ? `http://${npmMirror.address}:${npmMirror.port}/` : NPM_REGISTRY },
    { name: "NPM_CONFIG_AUDIT", value: "false" },
    { name: "NPM_CONFIG_FUND", value: "false" },
    { name: "NPM_CONFIG_UPDATE_NOTIFIER", value: "false" },
    { name: "CARGO_HOME", value: `${WORKSPACE_DIR}/.cargo` },
    { name: "BUNDLE_PATH", value: `${WORKSPACE_DIR}/.bundle/gems` },
    { name: "BUNDLE_USER_HOME", value: `${WORKSPACE_DIR}/.bundle` },
    { name: "NIX_CONFIG", value: NIX_CONFIG },
    ...(port === null
      ? []
      : ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"].map((name) => ({ name, value: `http://${proxy.address}:${port}` }))),
    ...(port === null ? [] : ["NO_PROXY", "no_proxy"].map((name) => ({ name, value: noProxy }))),
  ];
  const userEnv: EnvVar[] = settings.env.map((variable) => ({ name: variable.name, value: literalEnvValue(variable.value) }));

  const podAnnotations = { "sidecar.istio.io/inject": "false" };
  const sandboxLabels = { [ENVIRONMENT_LABEL]: env, [cluster.egressLabel]: names.egressClass };
  const builderLabels = { [ENVIRONMENT_LABEL]: env, [BUILDER_LABEL]: "true", [cluster.egressLabel]: names.builderEgressClass };

  // ── guardrails: the two network rules ──────────────────────────────────────
  // Each is complete on its own: it names both directions, so whatever it does not open is closed for its pods.
  const podsOf = (service: { namespace: string; podLabels: Record<string, string> }) => ({
    namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": service.namespace } },
    podSelector: { matchLabels: service.podLabels },
  });
  const door = (service: { namespace: string; podLabels: Record<string, string> }, port: number) => ({ to: [podsOf(service)], ports: [{ port, protocol: "TCP" }] });
  const waysOut = (port: number | null) => [
    door(gitGateway, gitGateway.podPort),
    ...(npmMirror ? [door(npmMirror, npmMirror.podPort)] : []),
    ...(port === null ? [] : [door(proxy, port)]),
  ];
  const sandboxPort = sites.length > 0 && ports ? ports.sandbox : null;
  const builderPort = ports ? ports.builder : null;
  // in from the router; out to the gateway, the mirror when there is one, and this environment's own proxy port
  const sandboxRule = {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: meta(names.networkRule, "sandbox-network"),
    spec: {
      podSelector: { matchLabels: sandboxLabels },
      policyTypes: ["Ingress", "Egress"],
      ingress: [{ from: [podsOf(router)] }],
      egress: waysOut(sandboxPort),
    },
  };
  // nothing may connect to a builder; out to the same places, on the builder's own proxy port
  const builderRule = {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: meta(names.builderNetworkRule, "builder-network"),
    spec: {
      podSelector: { matchLabels: builderLabels },
      policyTypes: ["Ingress", "Egress"],
      egress: waysOut(builderPort),
    },
  };

  // ── bake: the disk and the builder ─────────────────────────────────────────
  const disk = {
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: meta(names.disk, "golden-pvc"),
    spec: {
      accessModes: ["ReadWriteOnce"],
      storageClassName: cluster.storageClass,
      resources: { requests: { storage: settings.diskSize } },
    },
  };

  // the builder: fetch through the git gateway (no key), then install and build (no git at all)
  const buildRepos = repos.map((repo) => [repo.folder, repo.branch, `${gatewayBase}/${repo.scopeRepo}.git`].join("|")).join("\n");
  const builderMeta = meta(names.builder, "golden-builder");
  const workspaceMount = { name: "workspace", mountPath: WORKSPACE_DIR };
  // No time limit on keeping a finished Job: a deploy repo that finds it gone would make it, and run it, again.
  const builder = {
    apiVersion: "batch/v1",
    kind: "Job",
    // the gateway reads the note from here, on the Job; the pod never sees it
    metadata: { ...builderMeta, annotations: { ...builderMeta.annotations, [BUILD_NOTE_ANNOTATION]: input.buildNote } },
    spec: {
      backoffLimit: 2,
      activeDeadlineSeconds: cluster.buildTimeoutSeconds,
      template: {
        metadata: { labels: builderLabels, annotations: podAnnotations },
        spec: {
          restartPolicy: "Never",
          automountServiceAccountToken: false,
          enableServiceLinks: false,
          securityContext: { fsGroup: 1000 },
          ...noDns,
          ...scheduling,
          volumes: [
            { name: "workspace", persistentVolumeClaim: { claimName: names.disk } },
            { name: "clone-home", emptyDir: { medium: "Memory", sizeLimit: "16Mi" } },
            caVolume,
          ],
          initContainers: [
            {
              name: "clone",
              image,
              imagePullPolicy: "IfNotPresent",
              command: ["bash", "-c", CLONE_SCRIPT],
              env: [{ name: "BUILD_REPOS", value: literalEnvValue(buildRepos) }],
              resources: CLONE_RESOURCES,
              securityContext: CONTAINER_SECURITY,
              volumeMounts: [workspaceMount, { name: "clone-home", mountPath: "/tmp/clone-home" }, caMount],
            },
          ],
          containers: [
            {
              name: "build",
              image,
              imagePullPolicy: "IfNotPresent",
              command: ["bash", "-c", BUILD_SCRIPT],
              env: [
                ...userEnv,
                ...platformEnv(builderPort),
                { name: "BUILD_FOLDERS", value: repos.map((repo) => repo.folder).join(" ") },
                { name: "BUILD_MAIN_FOLDER", value: repos[0]!.folder },
                ...(settings.extraBuildCommands?.trim() ? [{ name: "EXTRA_BUILD_COMMANDS", value: literalEnvValue(settings.extraBuildCommands) }] : []),
              ],
              resources: size.builder,
              securityContext: CONTAINER_SECURITY,
              volumeMounts: [workspaceMount],
            },
          ],
        },
      },
    },
  };

  // ── golden: what a sandbox starts from, once the disk is built ─────────────
  const snapshotDoc = {
    apiVersion: "snapshot.storage.k8s.io/v1",
    kind: "VolumeSnapshot",
    metadata: meta(snapshot, "golden-snapshot"),
    spec: { volumeSnapshotClassName: cluster.snapshotClass, source: { persistentVolumeClaimName: names.disk } },
  };

  // the boot script the image runs at every start
  const bootSteps = {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: meta(names.bootSteps, "boot-steps"),
    data: { "prebake.sh": BOOT_SCRIPT },
  };

  // the template: no Secret, no cluster token, not root, only the named ports, and a claim cannot add variables
  const openPorts = [WORKSPACE_SERVER_PORT, ...Object.values(settings.ports).sort((a, b) => a - b)];
  const template = {
    apiVersion: "extensions.agents.x-k8s.io/v1alpha1",
    kind: "SandboxTemplate",
    metadata: meta(names.template, "sandbox-template"),
    spec: {
      envVarsInjectionPolicy: "Disallowed",
      networkPolicyManagement: "Unmanaged",
      podTemplate: {
        metadata: { labels: sandboxLabels, annotations: podAnnotations },
        spec: {
          enableServiceLinks: false,
          automountServiceAccountToken: false,
          securityContext: { fsGroup: 1000 },
          ...noDns,
          ...scheduling,
          volumes: [
            { name: "prebake", configMap: { name: names.bootSteps, defaultMode: 0o555, items: [{ key: "prebake.sh", path: "prebake.sh" }] } },
            caVolume,
          ],
          containers: [
            {
              name: "workspace",
              image,
              imagePullPolicy: "IfNotPresent",
              env: [...userEnv, { name: "WORKSPACE_TEMPLATE", value: env }, ...gitEnv, ...platformEnv(sandboxPort)],
              ports: openPorts.map((containerPort) => ({ containerPort })),
              readinessProbe: {
                tcpSocket: { port: WORKSPACE_SERVER_PORT },
                initialDelaySeconds: 30,
                periodSeconds: 5,
                failureThreshold: 6,
                timeoutSeconds: 3,
                successThreshold: 1,
              },
              resources: size.sandbox,
              securityContext: CONTAINER_SECURITY,
              volumeMounts: [{ name: "prebake", mountPath: "/etc/sandbox", readOnly: true }, caMount, workspaceMount],
            },
          ],
        },
      },
      volumeClaimTemplates: [
        {
          metadata: { name: "workspace" },
          spec: {
            accessModes: ["ReadWriteOnce"],
            storageClassName: cluster.storageClass,
            resources: { requests: { storage: settings.diskSize } },
            dataSource: { apiGroup: "snapshot.storage.k8s.io", kind: "VolumeSnapshot", name: snapshot },
          },
        },
      ],
    },
  };

  const warmPool = {
    apiVersion: "extensions.agents.x-k8s.io/v1alpha1",
    kind: "SandboxWarmPool",
    metadata: meta(names.warmPool, "warmpool"),
    spec: { replicas: settings.warmCount, sandboxTemplateRef: { name: names.template } },
  };

  // ── the lines for the proxy's own two files ────────────────────────────────
  const classes = [
    ...(sandboxPort === null ? [] : [{ egressClass: names.egressClass, portName: `env-${sandboxPort}`, port: sandboxPort, domains: sites, who: "its sandboxes" }]),
    ...(builderPort === null ? [] : [{ egressClass: names.builderEgressClass, portName: `bake-${builderPort}`, port: builderPort, domains: builderSites, who: "its builder, while the disk is built" }]),
  ];
  const about = (what: string): string => `# Sandbox environment ${env} (request ${requestId}): ${what}`;
  const proxyConfigLines = classes.flatMap((entry) => [about(entry.who), ...proxyClassLines(entry.egressClass, entry.port, entry.domains)]);
  const proxyServiceLines = classes.flatMap((entry) => [about(entry.who), `- { name: "${entry.portName}", port: ${entry.port}, targetPort: ${entry.port}, protocol: "TCP" }`]);

  const units: Array<[string, Array<Record<string, unknown> & { kind: string; metadata: { name: string } }>]> = [
    ["guardrails", [sandboxRule, builderRule]],
    ["bake", [disk, builder]],
    ["golden", [snapshotDoc, bootSteps, template, warmPool]],
  ];
  const fileName = (doc: { kind: string; metadata: { name: string } }): string => `${doc.kind}.${doc.metadata.name}.yaml`;
  const listOf = (unit: string): string[] => units.find(([name]) => name === unit)![1].map((doc) => `   - \`${cluster.deployFolder}/${unit}/${cluster.namespace}/${fileName(doc)}\``);
  const notes = [
    `# Sandbox environment "${env}"`,
    "",
    `Request ${requestId}. Settings fingerprint ${fingerprint}.`,
    "",
    "Nothing applies these files for you. Read them, add them to the deploy repo, and apply each step before the next.",
    "",
    "## Once per cluster, before the first generated environment",
    "",
    `The git gateway lets pods with the label \`${ENVIRONMENT_LABEL}\` in (its own network rule, port ${gitGateway.podPort}), and may read a Job by name in \`${cluster.namespace}\` (verb \`get\` on \`jobs\`, nothing more): it finds the build note there.`,
    "",
    "## Add and apply, in this order",
    "",
    "1. The cluster's rules:",
    ...listOf("guardrails"),
    `   If the cluster has a rule on which snapshots a disk may be copied from, add this environment's snapshot to it, by its exact name and not as a pattern: \`${snapshot}\`. Without it this environment's sandboxes cannot start.`,
    ...(classes.length > 0
      ? [
          `2. The proxy. Copy \`${PROXY_CONFIG_LINES_FILE}\` into its config, above the last \`http_access deny all\`, and \`${PROXY_SERVICE_LINES_FILE}\` into the ports of its Service. Check that the config parses before you apply it, then restart the proxy: it reads its config only at start. If another proxy stands in front of the internet, these sites must be on its list too:`,
          ...builderSites.map((site) => `   - \`${site}\`${sites.includes(site) ? "" : " (the builder only)"}`),
        ]
      : ["2. The proxy: nothing to do. This environment has no internet."]),
    "3. The disk and its builder:",
    ...listOf("bake"),
    `   Then wait until the Job \`${names.builder}\` has finished, and read its log.`,
    "4. Only after that Job has finished, add the rest. An apply before that would take the snapshot of a half-built disk:",
    ...listOf("golden"),
    "",
    "## The build note",
    "",
    `The builder file carries a signed build note (annotation \`${BUILD_NOTE_ANNOTATION}\` on the Job). It lets this Job, and only a Job named \`${names.builder}\` in \`${cluster.namespace}\`, fetch this environment's repositories through the git gateway, read-only, while its clone step runs. It is not a secret, and the builder holds no git key. The gateway serves repositories that are all private or all public, and refuses a mix.`,
    "",
    `The note works for ${cluster.buildNoteDays} days from when it was signed. Its end date is shown with the approved request. Before then, renew it ("Renew build note" beside the request, or POST \`/claw/api/v1/admin/sandbox-environment-requests/${requestId}/renew-build-note\`), download the files again and replace the builder file in the deploy repo; no other file changes. After its end date, builds of this environment are refused by the gateway ("note-expired") until the renewed file is applied.`,
    "",
    "## To build the disk again",
    "",
    `Run the same Job again (delete it and apply its file, or have the deploy tool replace it). It clones every repository anew. Sandboxes keep starting from \`${snapshot}\` until a new snapshot is taken under a new name and the template points at it.`,
    "",
  ].join("\n");

  const texts: Array<[string, string]> = [
    [NOTES_FILE, notes],
    ...units.flatMap(([unit, docs]) => docs.map((doc): [string, string] => [`k8s/${unit}/${cluster.namespace}/${fileName(doc)}`, yamlFile(head, doc)])),
    ...(classes.length > 0
      ? [
          [PROXY_CONFIG_LINES_FILE, `${proxyConfigLines.join("\n")}\n`] as [string, string],
          [PROXY_SERVICE_LINES_FILE, `${proxyServiceLines.join("\n")}\n`] as [string, string],
        ]
      : []),
  ];
  return {
    fingerprint,
    generatorVersion: GENERATOR_VERSION,
    files: texts.map(([file, content]) => ({ path: `${env}/${file}`, content, sha256: sha256(content) })),
  };
}

/** The files of a set that are Kubernetes objects, read back from their text. */
export function generatedObjects(set: Pick<GeneratedSet, "files">): Array<{ path: string; object: Record<string, unknown> }> {
  return set.files
    .filter((file) => file.path.endsWith(".yaml"))
    .flatMap((file) =>
      parseAllDocuments(file.content).map((doc) => ({ path: file.path, object: doc.toJS() as Record<string, unknown> })),
    );
}
