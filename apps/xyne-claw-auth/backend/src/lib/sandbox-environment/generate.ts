import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Document, isScalar, parseAllDocuments, visit } from "yaml";
import type { OrgCluster, SandboxEnvironmentLists } from "./platform.js";
import {
  MIXED_LIST_NOTE,
  WORKSPACE_SERVER_PORT,
  diskPlan,
  environmentNames,
  gitAddressStarts,
  offDiskProblems,
  offDiskWhy,
  prebuildsDisk,
  resolveRepos,
  type EnvironmentNetwork,
  type EnvironmentSettings,
  type OffDiskReason,
  type RepoVisibility,
} from "./settings.js";

/**
 * Settings in, deploy files out. Nothing here talks to a cluster, a git host
 * or any other service: the result is text a person reads, adds to the deploy
 * repo and applies by hand.
 *
 * What a set holds, under the environment's own folder:
 *  - k8s/<unit>/<namespace>/<Kind>.<name>.yaml: one object per file, laid out
 *    as the deploy repo lays its own out. The units are applied in this order:
 *    bake (the disk and the builder Job) and, only after that Job has finished,
 *    golden (the snapshot of the disk, the boot script, the template, the warm
 *    pool).
 *  - notes for whoever applies it.
 *
 * That is for a request that pre-builds a disk (settings.ts prebuildsDisk). One
 * that does not gets no disk, no builder and no snapshot: golden alone, with the
 * boot script, a template whose sandboxes keep the workspace folder in their own
 * VM (as the hand-written kata-workspace-template does), and the warm pool. Each
 * of its sandboxes clones every repository when it starts, through the git
 * gateway, and runs the boot steps, install steps too, after that clone.
 *
 * The network is the cluster's own, as it stands: a set holds no network rule,
 * no port and no list of sites. A pod carries the label of one of the classes
 * the cluster already has and calls the gatekeeper on that class's port, as the
 * hand-written templates do (POD_NETWORKS). Which sites a class may reach is
 * written in one place, the gatekeeper's own config.
 *
 * How a file is built:
 *  - Each one is a fixed structure, written out by the YAML library. What a
 *    person typed can fill a value; it can never add a field or a second
 *    object (every file is read back and compared before it is returned).
 *  - The scripts are fixed text. What a person typed reaches them only as the
 *    value of a variable, never as part of the script.
 *  - Same settings, same bytes. The set carries one fingerprint of everything
 *    it was made from, written into every file.
 *  - No key, token or Secret in any file, and none named. A builder clones over
 *    HTTPS with no login, so it puts on the disk only what anybody may read: the
 *    public GitHub repositories of the request (settings.ts diskPlan). Every
 *    other one is cloned by each sandbox when it starts, through the git
 *    gateway, which holds the organization's login: a disk holds fewer
 *    repositories than the profile, never more. Its clone step is the only one
 *    with git; the build step, which runs the repositories' own code, has none.
 */

/**
 * 3: one object per file in the deploy repo's own layout, HTTPS to the gateway, an egress class for each of the two pods.
 * 4: the sandboxes' rule lets in only a router pod that is not a sandbox pod (SANDBOX_POD_LABEL absent).
 * 5: the builder clones over ssh, with a git key that only its clone step has; it no longer uses the git gateway.
 * 6: no network rule, port or site list of its own: the pods use the cluster's classes, as the hand-written files do.
 * 7: the builder has no git key: it clones only the public GitHub repositories, over HTTPS with no login; the others are cloned by each sandbox at start.
 *    Still 7 with the choice of no pre-built disk: a set with a disk is byte for byte what it was, and one with none says so in its fingerprint (settingsFingerprint).
 */
export const GENERATOR_VERSION = 7;
/** On every generated object and pod. */
export const ENVIRONMENT_LABEL = "xyne.ai/generated-environment";
/** On a builder's pod, as on the hand-written builder's: the cluster's own rule that lets nothing in picks it by this. */
export const BUILDER_POD_LABELS = { "app.kubernetes.io/component": "golden-builder" };

/** One of the cluster's network classes: the label its rules pick a pod by, and its port on the gatekeeper. */
interface PodNetwork {
  egressClass: string;
  port: number;
  /** What a pod of the class calls without the proxy, beside the git gateway (a sandbox's). */
  noProxy: readonly string[];
}
const INSIDE = ["localhost", "127.0.0.1", "::1", ".svc", ".svc.cluster.local", ".cluster.local"];
/**
 * The classes a generated sandbox can have, by what its request says about the network. Not a setting of the platform
 * file, on purpose: these are the classes the hand-written files use, and no request and no file can name another port.
 *   package-sites: as kata-workspace-template. The gatekeeper lets this class reach the package sites on its list.
 *   none: as sbx-git-template. The gatekeeper refuses everything on this port; only git works, through the gateway.
 */
export const POD_NETWORKS: Readonly<Record<EnvironmentNetwork, PodNetwork>> = {
  "package-sites": { egressClass: "ws", port: 3130, noProxy: INSIDE },
  none: { egressClass: "git", port: 3131, noProxy: [...INSIDE, "169.254.169.254"] },
};
/** The builder's class, as Job.xyne-spaces-golden-builder.yaml. The same for every request. */
export const BUILDER_NETWORK: PodNetwork = { egressClass: "bake", port: 3134, noProxy: [...INSIDE, "169.254.169.254"] };
export const FINGERPRINT_ANNOTATION = "xyne.ai/settings-fingerprint";
export const REQUEST_ANNOTATION = "xyne.ai/environment-request";
/** The snapshot's number. Written once: the snapshot file and the template take it from here. */
export const SNAPSHOT_NUMBER = 1;

const WORKSPACE_DIR = "/home/nixuser/workspace";
/** Where the gateway's CA certificate is mounted in a sandbox: the only certificate its git trusts. */
export const GATEWAY_CA_DIR = "/etc/git-gateway-ca";
/** The npm registry itself: naming it beats any registry an image or a repository sets. */
export const NPM_REGISTRY = "https://registry.npmjs.org/";

/** The one text file of a set. It is read, and not added to the deploy repo. */
export const NOTES_FILE = "apply-notes.md";

export interface GeneratedFile {
  /** Path inside the download, e.g. "acme-web/k8s/golden/sandboxes/SandboxTemplate.acme-web-workspace-template.yaml". */
  path: string;
  content: string;
  sha256: string;
}

/** A repository of the request that its builder does not put on the disk, and why. */
export interface OffDiskRepo {
  /** Its place on the signed list (host/path). */
  repo: string;
  folder: string;
  reason: OffDiskReason;
}

export interface GeneratedSet {
  fingerprint: string;
  generatorVersion: number;
  files: GeneratedFile[];
  /** What the files leave off the disk: each sandbox clones these when it starts. Said to the approver, never a file. */
  offDisk: OffDiskRepo[];
}

export interface GenerateInput {
  settings: EnvironmentSettings;
  lists: SandboxEnvironmentLists;
  /** As the request's Claw org has them (clusterFor). */
  cluster: OrgCluster;
  /** What GitHub says of each github.com repository of the request, asked with no login (repo-visibility.ts). */
  visibility: RepoVisibility;
  requestId: string;
}

/** Thrown when a set cannot be generated; each problem is a line a person can act on. */
export class GenerationRefused extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join("; "));
    this.name = "GenerationRefused";
  }
}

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

/**
 * One value for everything a set is made from: the settings, the platform values, which repositories are on the disk
 * and the generator's own version.
 */
export function settingsFingerprint(input: Omit<GenerateInput, "requestId">): string {
  // the choice is said by onDisk, a list with a disk and null with none: so a set with a disk has the fingerprint, and
  // the bytes, it had before the choice was there
  const { prebuildDisk: _choice, ...settings } = input.settings;
  const onDisk = prebuildsDisk(input.settings) ? diskPlan(resolveRepos(input.settings), input.visibility).onDisk.map((repo) => repo.scopeRepo) : null;
  return sha256(
    JSON.stringify(
      canonical({ v: GENERATOR_VERSION, settings, lists: input.lists, cluster: input.cluster, onDisk }),
    ),
  );
}

// ── fixed script text ────────────────────────────────────────────────────────
// No value a person typed is ever put into these. The repository list, the
// folder names and the extra build commands arrive as variables.

/**
 * Runs first, alone: the only step with git. It clones the public GitHub
 * repositories of the request over HTTPS, as anybody could: no key, no token,
 * no login of any kind, and the way out through the gatekeeper, on the
 * builders' port.
 *
 * git here takes no setting from anywhere else: no system or user file, no
 * login, no transport but HTTPS, no redirect, no hook and no file-watch
 * program. It never runs inside a folder a previous build left on the disk:
 * each listed folder is removed and cloned again. The addresses arrive in
 * BUILD_REPOS, one "folder|branch|address|origin" line each; "origin" is the
 * address the request gave, which a sandbox's git sends to the git gateway.
 */
const CLONE_SCRIPT = `set -euo pipefail
export HOME=/tmp/clone-home
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
WORKSPACE=${WORKSPACE_DIR}
git_https() {
  git -c credential.helper= -c protocol.allow=never -c protocol.https.allow=always -c http.followRedirects=false -c "http.proxy=http://$BUILD_GIT_PROXY" -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"
}
# Git never runs inside a folder an earlier build wrote to: that folder's own hooks and settings would run here. Every
# listed folder is removed and cloned again, from a folder the disk cannot reach.
cd "$HOME"
while IFS='|' read -r folder branch url origin; do
  if [ -z "$folder" ]; then continue; fi
  case "$folder" in .|..|*/*) echo "FATAL: $folder is not a folder name"; exit 1 ;; esac
  echo "== $folder: cloning $branch =="
  # A new pod's network opens a moment after the pod starts, so the first try may find it closed.
  for wait in 2 4 8 16 0; do
    rm -rf -- "$WORKSPACE/$folder"
    if git_https clone --depth=1 --template= -b "$branch" -- "$url" "$WORKSPACE/$folder"; then break; fi
    if [ "$wait" = 0 ]; then echo "FATAL: $folder could not be cloned"; exit 1; fi
    echo "   $folder: next try in $wait seconds"
    sleep "$wait"
  done
  # What a sandbox fetches from: the request's own address, which goes to the gateway there.
  git_https --git-dir="$WORKSPACE/$folder/.git" remote set-url origin "$origin"
  echo "   $folder is at $(git_https --git-dir="$WORKSPACE/$folder/.git" rev-parse --short HEAD)"
done <<REPOS
$BUILD_REPOS
REPOS
echo "== clone finished =="
`;

/**
 * Runs after the clone, with no git. A step that fails stops the build, so
 * a broken disk is never snapshotted. Before and after its work it checks that
 * the disk holds the folders of the repositories on it and nothing else.
 *
 * It downloads only what the builders' port of the gatekeeper lets through: npm
 * packages. Ruby, Rust and Python packages, and what a yarn.lock takes from
 * yarn's own registry, are not on that port's list. Such an install could
 * only fail, so it is not tried and does not stop the build: those packages are
 * not on the disk, and the log says so.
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
    # yarn 1 writes its registry's address next to each package; yarn 2 and later use it without naming it
    if grep -q -e 'registry\\.yarnpkg\\.com' -e '^__metadata:' yarn.lock; then echo "SKIP $1: the packages of yarn.lock come from registry.yarnpkg.com, which a builder cannot reach, so they are not on this disk"
    elif command -v yarn >/dev/null 2>&1; then yarn install --frozen-lockfile; else echo "SKIP $1: yarn.lock found, yarn is not in this image"; fi
  elif [ -f package-lock.json ]; then
    if command -v npm >/dev/null 2>&1; then npm ci --no-audit --no-fund; else echo "SKIP $1: package-lock.json found, npm is not in this image"; fi
  fi
  for file in Gemfile.lock Cargo.lock requirements.txt poetry.lock uv.lock Pipfile.lock; do
    if [ -f "$file" ]; then echo "SKIP $1: $file found; a builder cannot reach the sites of its packages, so they are not on this disk"; fi
  done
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
    `# Generated by claw-auth for sandbox environment "${input.settings.name}" (request ${input.requestId}),`,
    `# of the organization with Claw org id ${input.cluster.clawOrg}.`,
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

/** The whole set for one environment. Throws GenerationRefused when the platform cannot serve these settings. */
export function generateEnvironmentFiles(input: GenerateInput): GeneratedSet {
  const { settings, lists, cluster, visibility, requestId } = input;
  const env = settings.name;
  const names = environmentNames(env);
  const repos = resolveRepos(settings);
  // no disk: nothing is cloned in advance, so nothing is left off a disk either, and GitHub's answers do not count
  const withDisk = prebuildsDisk(settings);
  const { onDisk, offDisk } = withDisk ? diskPlan(repos, visibility) : { onDisk: [], offDisk: [] };
  const size = lists.resourceSizes[settings.resources];
  const image = cluster.images[settings.image];
  const gitHosts = [...new Set(repos.map((repo) => repo.host))].sort();

  const problems: string[] = [];
  if (!size) problems.push("resources: not on the list of CPU and memory sizes");
  if (!image) problems.push("image: not on the list of base images");
  if (withDisk && (settings.diskSize === undefined || !lists.diskSizes.includes(settings.diskSize))) problems.push("diskSize: not on the list of disk sizes");
  if (!withDisk && (settings.diskSize !== undefined || settings.extraBuildCommands !== undefined)) problems.push("diskSize, extraBuildCommands: only a request that pre-builds a disk has them");
  for (const host of gitHosts) {
    if (!cluster.gatewayGitHosts.includes(host)) problems.push(`repos: the git gateway does not serve ${host}, so a sandbox cannot fetch from it`);
  }
  // a set is made only once GitHub has said of each repository whether it goes on the disk: the same answers give the same files
  for (const repo of offDisk) if (repo.reason === "unknown") problems.push(`repos: GitHub did not say whether ${repo.scopeRepo} is public, so the files can't be made yet; try again in a few minutes`);
  problems.push(...offDiskProblems(settings, visibility));
  if (problems.length > 0 || !size || !image) throw new GenerationRefused([...new Set(problems)]);

  const fingerprint = settingsFingerprint(input);
  const head = header(input, fingerprint);
  const snapshot = `${names.snapshotPrefix}-v${SNAPSHOT_NUMBER}`;
  const { gitGateway, proxy } = cluster.services;
  const network = POD_NETWORKS[settings.network];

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

  // A pod has no DNS and calls the gateway and the proxy by their fixed addresses; the proxy looks up
  // outside names, the builder's git host too. The one "nameserver" is the pod itself: Kubernetes wants one written down, and nothing answers there.
  const noDns = { dnsPolicy: "None", dnsConfig: { nameservers: ["127.0.0.1"] } };
  const scheduling = {
    runtimeClassName: cluster.runtimeClass,
    nodeSelector: cluster.scheduling.nodeSelector,
    tolerations: cluster.scheduling.tolerations,
  };

  // a sandbox's git: every address form a request may use (gitAddressStarts) goes to the gateway, over HTTPS, under its own CA
  const gatewayBase = `https://${gitGateway.address}${gitGateway.port === 443 ? "" : `:${gitGateway.port}`}`;
  const gitRewrites = cluster.gatewayGitHosts.flatMap((host) =>
    gitAddressStarts(host).map((from) => ({ key: `url.${gatewayBase}/${host}/.insteadOf`, value: from })),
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

  // Written AFTER a person's variables: in a pod the later one wins, so none of these can be replaced.
  const platformEnv = ({ port, noProxy }: PodNetwork, ...direct: string[]): EnvVar[] => [
    { name: "TERM", value: "xterm" },
    { name: "LANG", value: "C.UTF-8" },
    { name: "LC_ALL", value: "C.UTF-8" },
    { name: "NPM_CONFIG_REGISTRY", value: NPM_REGISTRY },
    { name: "NPM_CONFIG_AUDIT", value: "false" },
    { name: "NPM_CONFIG_FUND", value: "false" },
    { name: "NPM_CONFIG_UPDATE_NOTIFIER", value: "false" },
    { name: "CARGO_HOME", value: `${WORKSPACE_DIR}/.cargo` },
    { name: "BUNDLE_PATH", value: `${WORKSPACE_DIR}/.bundle/gems` },
    { name: "BUNDLE_USER_HOME", value: `${WORKSPACE_DIR}/.bundle` },
    { name: "NIX_CONFIG", value: NIX_CONFIG },
    ...["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"].map((name) => ({ name, value: `http://${proxy.address}:${port}` })),
    ...["NO_PROXY", "no_proxy"].map((name) => ({ name, value: [...noProxy, ...direct].join(",") })),
  ];
  const userEnv: EnvVar[] = settings.env.map((variable) => ({ name: variable.name, value: literalEnvValue(variable.value) }));

  const podAnnotations = { "sidecar.istio.io/inject": "false" };
  const sandboxLabels = { [ENVIRONMENT_LABEL]: env, [cluster.egressLabel]: network.egressClass };
  const builderLabels = { [ENVIRONMENT_LABEL]: env, ...BUILDER_POD_LABELS, [cluster.egressLabel]: BUILDER_NETWORK.egressClass };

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

  // the builder: clone the public repositories over HTTPS with no login, then install and build (with no git at all).
  // The address is GitHub's own for the repository on the list, never the text the request typed.
  const buildRepos = onDisk.map((repo) => [repo.folder, repo.branch, `https://${repo.host}/${repo.path}.git`, repo.url].join("|")).join("\n");
  const workspaceMount = { name: "workspace", mountPath: WORKSPACE_DIR };
  // No time limit on keeping a finished Job: a deploy repo that finds it gone would make it, and run it, again.
  const builder = {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: meta(names.builder, "golden-builder"),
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
          ],
          initContainers: [
            {
              name: "clone",
              image,
              imagePullPolicy: "IfNotPresent",
              command: ["bash", "-c", CLONE_SCRIPT],
              env: [
                { name: "BUILD_REPOS", value: literalEnvValue(buildRepos) },
                { name: "BUILD_GIT_PROXY", value: `${proxy.address}:${BUILDER_NETWORK.port}` },
              ],
              resources: CLONE_RESOURCES,
              securityContext: CONTAINER_SECURITY,
              volumeMounts: [workspaceMount, { name: "clone-home", mountPath: "/tmp/clone-home" }],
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
                ...platformEnv(BUILDER_NETWORK),
                { name: "BUILD_FOLDERS", value: onDisk.map((repo) => repo.folder).join(" ") },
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
          hostAliases: [{ ip: "127.0.0.1", hostnames: ["localhost"] }],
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
              env: [...userEnv, { name: "WORKSPACE_TEMPLATE", value: env }, ...gitEnv, ...platformEnv(network, gitGateway.address)],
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
              // with no disk the workspace folder is the VM's own, as in the hand-written kata-workspace-template
              volumeMounts: [{ name: "prebake", mountPath: "/etc/sandbox", readOnly: true }, caMount, ...(withDisk ? [workspaceMount] : [])],
            },
          ],
        },
      },
      ...(withDisk
        ? {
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
          }
        : {}),
    },
  };

  const warmPool = {
    apiVersion: "extensions.agents.x-k8s.io/v1alpha1",
    kind: "SandboxWarmPool",
    metadata: meta(names.warmPool, "warmpool"),
    spec: { replicas: settings.warmCount, sandboxTemplateRef: { name: names.template } },
  };

  const units: Array<[string, Array<Record<string, unknown> & { kind: string; metadata: { name: string } }>]> = withDisk
    ? [
        ["bake", [disk, builder]],
        ["golden", [snapshotDoc, bootSteps, template, warmPool]],
      ]
    : [["golden", [bootSteps, template, warmPool]]];
  const fileName = (doc: { kind: string; metadata: { name: string } }): string => `${doc.kind}.${doc.metadata.name}.yaml`;
  const listOf = (unit: string): string[] => units.find(([name]) => name === unit)![1].map((doc) => `   - \`${cluster.deployFolder}/${unit}/${cluster.namespace}/${fileName(doc)}\``);
  const whose = [
    `# Sandbox environment "${env}"`,
    "",
    `Request ${requestId}. Settings fingerprint ${fingerprint}.`,
    "",
    "## Whose it is",
    "",
    `Claw org \`${cluster.clawOrg}\`. Every sandbox of this environment can read the code of these repositories:`,
    "",
    // what a sandbox may do with each one is not written here: an approved change can switch it, and its branches, while
    // these files stay as they are. The approval screen and the profile show it
    ...repos.map((repo) => `- ${repo.scopeRepo}, branch \`${repo.branch}\``),
    "",
    "Do not apply these files if a repository belongs to another organization.",
    "",
  ];
  const sandboxNetwork = `- The sandboxes: \`${cluster.egressLabel}: ${network.egressClass}\`, port ${network.port} of the gatekeeper${settings.network === "none" ? ", which lets nothing through. Git works, through the git gateway" : ". They reach the package sites on that class's list, and git through the git gateway"}.`;
  const noDiskNotes = [
    ...whose,
    "## No disk",
    "",
    "This environment has no pre-built disk: no builder, no snapshot, and no disk for its sandboxes. Each sandbox keeps its workspace folder in its own VM, and clones every repository on the list when it starts, through the git gateway, which holds the organization's own login. Its boot steps, install steps too, run in the sandbox after that clone, at every start.",
    "",
    "It uses no disk at all, so it takes nothing of the namespace's quota on disks (persistent volume claims).",
    "",
    "Nothing applies these files for you. Read them, add them to the deploy repo, and apply them:",
    "",
    ...listOf("golden"),
    "",
    "## The network",
    "",
    "Nothing here opens a port, adds a network rule or lists a site. The sandboxes use a class the cluster already has:",
    "",
    sandboxNetwork,
    "",
  ];
  const notes = withDisk ? [
    ...whose,
    "## What is on the disk",
    "",
    "The builder clones only public GitHub repositories, over HTTPS and with no login, as anybody could. It is given nothing to sign in with.",
    "",
    ...(onDisk.length > 0
      ? ["On the disk, cloned by the builder, with their npm packages installed:", "", ...onDisk.map((repo) => `- ${repo.scopeRepo}, in \`${repo.folder}\``)]
      : ["Nothing: no repository of this environment is public on GitHub, so the disk holds no code."]),
    ...(offDisk.length > 0
      ? [
          "",
          "Not on the disk. Each sandbox clones these when it starts, through the git gateway, which holds the organization's own login; no package is installed for them in advance:",
          "",
          ...offDisk.map((repo) => `- ${repo.scopeRepo}, in \`${repo.folder}\`: ${offDiskWhy(repo)}`),
          "",
          MIXED_LIST_NOTE,
        ]
      : []),
    "",
    "Nothing applies these files for you. Read them, add them to the deploy repo, and apply each step before the next.",
    "",
    "## Add and apply, in this order",
    "",
    `1. If the cluster has a rule on which snapshots a disk may be copied from, add this environment's snapshot to it, by its exact name and not as a pattern: \`${snapshot}\`. Without it this environment's sandboxes cannot start.`,
    "2. The disk and its builder:",
    ...listOf("bake"),
    `   Then wait until the Job \`${names.builder}\` has finished, and read its log.`,
    "3. Only after that Job has finished, add the rest. An apply before that would take the snapshot of a half-built disk:",
    ...listOf("golden"),
    "",
    "## The network",
    "",
    "Nothing here opens a port, adds a network rule or lists a site. The pods use classes the cluster already has:",
    "",
    sandboxNetwork,
    `- The builder: \`${cluster.egressLabel}: ${BUILDER_NETWORK.egressClass}\`, port ${BUILDER_NETWORK.port}. It clones from GitHub and installs npm packages. Ruby, Rust and Python packages, and those yarn takes from its own registry, are not on that class's list, so they are not put on the disk.`,
    "",
    "## The builder's two steps",
    "",
    "`clone` runs first and is the only one with git. It clones the repositories on the disk, and nothing else. `build` then runs their own code, and has no git. No file here names anything to sign in with, and no sandbox has one: its git goes through the git gateway.",
    "",
    "## To build the disk again",
    "",
    `Run the same Job again (delete it and apply its file, or have the deploy tool replace it). It clones every repository on the disk anew. Sandboxes keep starting from \`${snapshot}\` until a new snapshot is taken under a new name and the template points at it.`,
    "",
  ].join("\n") : noDiskNotes.join("\n");

  const texts: Array<[string, string]> = [
    [NOTES_FILE, notes],
    ...units.flatMap(([unit, docs]) => docs.map((doc): [string, string] => [`k8s/${unit}/${cluster.namespace}/${fileName(doc)}`, yamlFile(head, doc)])),
  ];
  return {
    fingerprint,
    generatorVersion: GENERATOR_VERSION,
    files: texts.map(([file, content]) => ({ path: `${env}/${file}`, content, sha256: sha256(content) })),
    offDisk: offDisk.map((repo) => ({ repo: repo.scopeRepo, folder: repo.folder, reason: repo.reason })),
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
