import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { gitScopeReposForProfile, readUnverifiedGitBuildNote } from "xyne-claw-shared";
import { parseAllDocuments } from "yaml";
import { BUILD_NOTE_ANNOTATION } from "./build-note.js";
import { BUILDER_LABEL, ENVIRONMENT_LABEL, FINGERPRINT_ANNOTATION, type GeneratedFile } from "./generate.js";
import type { SandboxEnvironmentCluster, SandboxEnvironmentLists } from "./platform.js";
import {
  DOMAIN_PATTERN,
  INSIDE_SUFFIXES,
  SECRET_VALUE_PATTERNS,
  WORKSPACE_SERVER_PORT,
  allowedDomains,
  environmentNames,
  isInsideName,
  isReservedEnvName,
  profileFromSettings,
  type EnvironmentSettings,
} from "./settings.js";

/** The clone script's one git function, word for word (C5): the only place git is called. */
const CLONE_GIT_FUNCTION = `git_gw() {
  git -c credential.helper= -c http.followRedirects=false -c protocol.allow=never -c protocol.http.allow=always \\
    -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"
}
`;
/** No system or user git config, and git never asks for a login (C5). */
const CLONE_GIT_VARIABLES = "export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0\n";

/**
 * The security checklist for a generated set (C1 to C25), checked
 * on the TEXT of the files: each file is read back and looked at as whoever
 * applies it would see it. It knows nothing of how the generator builds a
 * file, only what a safe file looks like, so a later change to the generator
 * that breaks a rule is refused here.
 *
 * It runs for every preview and every approval. A set with one problem is not
 * shown as approvable and is never saved. There is no switch that turns a rule
 * off or only reports it.
 *
 * C20 (a file in the deploy repo still matches its saved copy) is checked
 * later, against the saved set: see verifyFiles in requests.ts.
 *
 * C25 (the build note) is read here WITHOUT its signature, the same way for a
 * preview and for an approval: only a gateway holding the public key can check
 * a signature, and a preview's note is signed with a key no gateway holds.
 */

export interface ChecklistInput {
  files: readonly GeneratedFile[];
  fingerprint: string;
  settings: EnvironmentSettings;
  lists: SandboxEnvironmentLists;
  cluster: SandboxEnvironmentCluster;
  proxyPort: number | null;
}

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const obj = (value: unknown): Obj => (isObj(value) ? value : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const same = (a: unknown, b: unknown): boolean => isDeepStrictEqual(a, b);
const sameSet = (a: readonly string[], b: readonly string[]): boolean => same([...new Set(a)].sort(), [...new Set(b)].sort());

/** Every key of an object tree, with the value under it. */
function walk(value: unknown, visit: (key: string, value: unknown) => void): void {
  if (Array.isArray(value)) for (const entry of value) walk(entry, visit);
  else if (isObj(value)) {
    for (const [key, inner] of Object.entries(value)) {
      visit(key, inner);
      walk(inner, visit);
    }
  }
}

const SECRET_KEYS = new Set(["secret", "secretRef", "secretKeyRef", "secretName", "imagePullSecrets", "serviceAccountToken", "projected"]);
/**
 * Everything a generated pod and its containers may hold. A field that is not named here (a hook, another
 * probe, a host port, a priority) is refused, so a new kind of opening does not need a rule of its own first.
 */
const POD_FIELDS = new Set([
  "automountServiceAccountToken", "enableServiceLinks", "securityContext", "dnsPolicy", "dnsConfig", "hostAliases",
  "runtimeClassName", "tolerations", "affinity", "volumes", "containers",
]);
const BUILDER_POD_FIELDS = new Set([...POD_FIELDS, "restartPolicy", "initContainers"]);
const CONTAINER_FIELDS = new Set(["name", "image", "imagePullPolicy", "env", "resources", "securityContext", "volumeMounts"]);
const BUILDER_CONTAINER_FIELDS = new Set([...CONTAINER_FIELDS, "command"]);
const SANDBOX_CONTAINER_FIELDS = new Set([...CONTAINER_FIELDS, "envFrom", "ports", "readinessProbe"]);
const SAFE_CONTAINER = {
  runAsNonRoot: true,
  runAsUser: 1000,
  runAsGroup: 1000,
  privileged: false,
  allowPrivilegeEscalation: false,
  capabilities: { drop: ["ALL"] },
  seccompProfile: { type: "RuntimeDefault" },
};
const WORKSPACE_PATH = "/home/nixuser/workspace";

/**
 * The three fixed scripts, by the checksum of the text that was reviewed. A script that changes is refused until
 * somebody has read the new text against C1, C5, C9 and C24 and put its checksum here.
 */
const REVIEWED_SCRIPTS = {
  clone: "3ed82f1975e19b12057ab88b5cbc06155eda5cc888e8522e302a859c44aadf3e",
  build: "525e75264402d66e557de6e88d52e401b3f485a192d003f21b505fa4283f1790",
  boot: "e46c5121ff87cecfc703d277fcee80cd3bcc61388f51db9314e937d9dd362dca",
};
const IMAGE_BY_DIGEST = /^[a-z0-9][a-z0-9._/:-]{0,200}@sha256:[a-f0-9]{64}$/;
const SWALLOWED_FAILURE = /\|\|\s*(?:true|:|echo)\b|\bset \+e\b/;
const FETCHES = /\bgit (?:clone|fetch|pull)\b|\bcurl\b|\bwget\b|(?<![.\w/-])ssh\s/;

const SMOKE_LINES = [
  /^# [^\n]*$/,
  /^set -e$/,
  /^cd \/w$/,
  /^for r in (?:'[A-Za-z0-9._-]+' ?)+; do$/,
  /^ {2}test -d "\$r\/\.git" \|\| \{ echo "MISSING repo \$r"; exit 1; \}$/,
  /^done$/,
  /^for entry in \*; do$/,
  /^ {2}\[ -e "\$entry" \] \|\| continue$/,
  /^ {2}case "\$entry" in$/,
  /^ {4}(?:'[A-Za-z0-9._+-]+'\|?)+\) ;;$/,
  /^ {4}\*\) echo "[A-Za-z$ ']+"; exit 1 ;;$/,
  /^ {2}esac$/,
  /^echo "smoke OK"$/,
  /^$/,
];

export function checklistProblems(input: ChecklistInput): string[] {
  try {
    return [...new Set(check(input))];
  } catch (err) {
    return [`a generated file could not be checked (${err instanceof Error ? err.message : "unknown error"})`];
  }
}

function check({ files, fingerprint, settings, lists, cluster, proxyPort }: ChecklistInput): string[] {
  const problems: string[] = [];
  const fail = (rule: string, text: string): void => void problems.push(`${rule}: ${text}`);
  const env = settings.name;
  const names = environmentNames(env);
  const profile = profileFromSettings(settings);
  const domains = allowedDomains(settings, lists);
  const internet = domains.length > 0;
  const { gitGateway, npmMirror, proxy } = cluster.services;

  // ── the files themselves ───────────────────────────────────────────────────
  const expectedFiles = [
    `00-${env}-apply-notes.md`,
    `01-${env}-golden-pvc.yaml`,
    `02-${env}-golden-builder-job.yaml`,
    `03-${env}-golden-snapshot.yaml`,
    `04-prebake-${env}-cm.yaml`,
    `05-sandbox-template-${env}.yaml`,
    `06-${env}-warmpool.yaml`,
    ...(internet ? [`07-${env}-egress-proxy-networkpolicy.yaml`, `08-${env}-egress-proxy-list-cm.yaml`] : []),
    `smoke-${env}.sh`,
  ].map((file) => `${env}/${file}`);
  if (!same(files.map((file) => file.path).sort(), [...expectedFiles].sort())) {
    fail("C3", `the set must hold exactly these files and no other: ${expectedFiles.join(", ")}`);
  }
  const objects: Array<{ path: string; object: Obj }> = [];
  for (const file of files) {
    if (createHash("sha256").update(file.content, "utf8").digest("hex") !== file.sha256) fail("C20", `${file.path} does not match its own checksum`);
    if (!file.path.endsWith(".yaml")) continue;
    // kubectl reads YAML the 1.1 way, where a bare no, on or 1_000 is not text
    const docs = parseAllDocuments(file.content, { version: "1.1" });
    if (docs.length !== 1 || docs[0]!.errors.length > 0 || !isObj(docs[0]!.toJS())) {
      fail("C3", `${file.path} must hold exactly one object`);
      continue;
    }
    objects.push({ path: file.path, object: docs[0]!.toJS() as Obj });
  }
  const ofKind = (kind: string): Obj[] => objects.filter((entry) => entry.object["kind"] === kind).map((entry) => entry.object);
  const allowedKinds: Record<string, number> = {
    PersistentVolumeClaim: 1,
    Job: 1,
    VolumeSnapshot: 1,
    SandboxTemplate: 1,
    SandboxWarmPool: 1,
    ConfigMap: internet ? 2 : 1,
    NetworkPolicy: internet ? 1 : 0,
  };
  for (const { path, object } of objects) {
    const kind = str(object["kind"]);
    if (!Object.hasOwn(allowedKinds, kind)) fail(kind === "Secret" ? "C1" : "C3", `${path} is a ${kind || "nameless object"}, which a generated set never holds`);
    const metadata = obj(object["metadata"]);
    if (metadata["namespace"] !== cluster.namespace) fail("C8", `${path} is not in the fixed namespace`);
    if (obj(metadata["labels"])[ENVIRONMENT_LABEL] !== env) fail("C3", `${path} does not carry the environment label`);
    if (obj(metadata["annotations"])[FINGERPRINT_ANNOTATION] !== fingerprint) fail("C20", `${path} does not carry this set's fingerprint`);
    walk(object, (key) => {
      if (key === "ipBlock") fail("C4", `${path} names a direct address range`);
      if (key === "namespaceSelector") fail("C4", `${path} reaches into another namespace`);
      if (key === "hostPath") fail("C11", `${path} mounts a path of the node`);
      if (key === "serviceAccountName" || key === "serviceAccount") fail("C8", `${path} names a service account`);
      if (key === "valueFrom") fail("C1", `${path} takes a variable's value from another object`);
    });
  }
  for (const [kind, count] of Object.entries(allowedKinds)) {
    if (ofKind(kind).length !== count) fail("C3", `the set must hold ${count} ${kind}, it holds ${ofKind(kind).length}`);
  }

  const [disk] = ofKind("PersistentVolumeClaim");
  const [job] = ofKind("Job");
  const [snapshot] = ofKind("VolumeSnapshot");
  const [template] = ofKind("SandboxTemplate");
  const [warmPool] = ofKind("SandboxWarmPool");
  const [policy] = ofKind("NetworkPolicy");
  const configMaps = ofKind("ConfigMap");
  const bootSteps = configMaps.find((map) => obj(map["metadata"])["name"] === names.bootSteps);
  const proxyList = configMaps.find((map) => obj(map["metadata"])["name"] === names.proxyList);
  const nameOf = (object: Obj | undefined): unknown => obj(object?.["metadata"])["name"];

  // ── the two pods ───────────────────────────────────────────────────────────
  const builderPod = obj(obj(job?.["spec"])["template"]);
  const sandboxPod = obj(obj(template?.["spec"])["podTemplate"]);
  const gitHostsOf = [...new Set(gitScopeReposForProfile(profile).map((repo) => repo.slice(0, repo.indexOf("/"))))].sort();
  if (gitHostsOf.some((host) => !cluster.gatewayGitHosts.includes(host))) fail("C5", "a repository is on a git host the git gateway does not serve");
  const gatewayBase = `http://${gitGateway.hostnames[0]}:${gitGateway.port}`;
  const imageWanted = cluster.images[settings.image];

  const checkPod = (who: "builder" | "sandbox", pod: Obj): void => {
    const spec = obj(pod["spec"]);
    const labels = obj(obj(pod["metadata"])["labels"]);
    if (labels[ENVIRONMENT_LABEL] !== env) fail("C22", `the ${who} pod does not carry the environment label, so the network rules do not select it`);
    if (who === "builder" ? labels[BUILDER_LABEL] !== "true" : Object.hasOwn(labels, BUILDER_LABEL)) {
      fail("C22", who === "builder" ? "the builder pod does not carry the builder label, so the fixed builder rule does not select it" : "a sandbox pod carries the builder label");
    }
    for (const field of Object.keys(spec)) {
      if (!(who === "builder" ? BUILDER_POD_FIELDS : POD_FIELDS).has(field)) fail("C11", `the ${who} pod sets ${field}, which a generated pod does not have`);
    }
    if (!same(spec["securityContext"], { fsGroup: 1000 })) fail("C11", `the ${who} pod does not have the fixed security settings`);
    if (spec["automountServiceAccountToken"] !== false) fail("C2", `the ${who} pod does not switch the cluster token off`);
    if (spec["enableServiceLinks"] !== false) fail("C12", `the ${who} pod is handed the address of every service in the namespace`);
    if (spec["runtimeClassName"] !== cluster.runtimeClass) fail("C8", `the ${who} pod does not name the fixed runtime class`);
    for (const key of ["hostNetwork", "hostPID", "hostIPC"]) if (spec[key] !== undefined) fail("C11", `the ${who} pod sets ${key}`);
    if (spec["nodeName"] !== undefined || spec["nodeSelector"] !== undefined) fail("C8", `the ${who} pod picks its own node`);
    const terms = arr(obj(obj(obj(spec["affinity"])["nodeAffinity"])["requiredDuringSchedulingIgnoredDuringExecution"])["nodeSelectorTerms"]);
    const pinned =
      terms.length === 1 &&
      arr(obj(terms[0])["matchExpressions"]).some((expression) =>
        same(expression, { key: "cloud.google.com/gke-nodepool", operator: "In", values: [cluster.nodePool] }),
      );
    if (!pinned) fail("C8", `the ${who} pod is not held to the fixed node pool`);
    if (obj(spec["securityContext"])["runAsUser"] === 0) fail("C11", `the ${who} pod runs as root`);

    // no DNS; only the fixed addresses in the hosts file
    if (spec["dnsPolicy"] !== "None" || !same(obj(spec["dnsConfig"])["nameservers"], ["127.0.0.1"]) || obj(spec["dnsConfig"])["searches"] !== undefined) {
      fail("C4", `the ${who} pod has DNS`);
    }
    // one address may carry several fixed names (two git hosts behind one address), so names are collected per address
    const hostsFile = new Map<string, string[]>();
    const fixedNames: Array<[string, string[]]> = [
      ["127.0.0.1", ["localhost", "postgres", "redis"]],
      [gitGateway.address, gitGateway.hostnames],
      [npmMirror.address, npmMirror.hostnames],
      ...(internet ? ([[proxy.address, proxy.hostnames]] as Array<[string, string[]]>) : []),
    ];
    for (const [address, names] of fixedNames) hostsFile.set(address, [...(hostsFile.get(address) ?? []), ...names]);
    for (const alias of arr(spec["hostAliases"])) {
      const allowed = hostsFile.get(str(obj(alias)["ip"]));
      if (!allowed || !arr(obj(alias)["hostnames"]).every((name) => allowed.includes(str(name)))) {
        fail("C4", `the ${who} pod's hosts file holds an address or a name that is not one of the fixed ones`);
      }
    }

    const initContainers = arr(spec["initContainers"]).map(obj);
    const containers = arr(spec["containers"]).map(obj);
    if (spec["ephemeralContainers"] !== undefined) fail("C11", `the ${who} pod has an extra container`);
    for (const container of [...initContainers, ...containers]) {
      const name = `${who} container "${str(container["name"])}"`;
      const security = obj(container["securityContext"]);
      const capabilities = obj(security["capabilities"]);
      const runAsUser = security["runAsUser"];
      if (security["runAsNonRoot"] !== true || typeof runAsUser !== "number" || runAsUser < 1) fail("C11", `${name} may run as root`);
      if (security["privileged"] !== false) fail("C11", `${name} is not marked as never privileged`);
      if (security["allowPrivilegeEscalation"] !== false) fail("C11", `${name} may gain privileges`);
      if (!arr(capabilities["drop"]).includes("ALL") || capabilities["add"] !== undefined) fail("C11", `${name} keeps capabilities`);
      if (!imageWanted || container["image"] !== imageWanted || !IMAGE_BY_DIGEST.test(str(container["image"]))) {
        fail("C13", `${name} does not run the chosen image of the fixed list by its digest`);
      }
      for (const field of Object.keys(container)) {
        if (!(who === "builder" ? BUILDER_CONTAINER_FIELDS : SANDBOX_CONTAINER_FIELDS).has(field)) fail("C11", `${name} sets ${field}, which a generated container does not have`);
      }
      if (!same(security, SAFE_CONTAINER)) fail("C11", `${name} does not have the fixed security settings`);
      const resources = obj(container["resources"]);
      const size = lists.resourceSizes[settings.resources];
      if (container["name"] !== "clone" && !same(resources, who === "builder" ? size?.builder : size?.sandbox)) fail("C17", `${name} does not have the chosen CPU and memory size`);
      for (const part of ["requests", "limits"]) {
        if (!str(obj(resources[part])["cpu"]) || !str(obj(resources[part])["memory"])) fail("C17", `${name} has no CPU and memory ${part}`);
      }
      const command = arr(container["command"]);
      if (who === "builder" && (command.length !== 3 || command[0] !== "bash" || command[1] !== "-c" || container["args"] !== undefined)) {
        fail("C9", `${name} does not run one fixed script`);
      }
      if (who === "sandbox" && (container["command"] !== undefined || container["args"] !== undefined)) fail("C9", `${name} replaces the image's own start command`);

      const variables = arr(container["env"]).map(obj);
      const seen = new Set<string>();
      for (const variable of variables) {
        const variableName = str(variable["name"]);
        if (seen.has(variableName)) fail("C15", `${name} sets ${variableName} twice, so one value replaces the other`);
        seen.add(variableName);
        if (typeof variable["value"] !== "string" || Object.keys(variable).some((key) => key !== "name" && key !== "value")) {
          fail("C1", `${name} does not give ${variableName} as plain text`);
        }
        // "$(NAME)" is filled in by Kubernetes; what runs would not be what was reviewed
        if (str(variable["value"]).replace(/\$\$/g, "").includes("$(")) fail("C5", `${name}: Kubernetes would rewrite the value of ${variableName}`);
        if (SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(str(variable["value"])))) fail("C10", `${name}: the value of ${variableName} looks like a secret`);
      }
      const valueOf = (variableName: string): string | undefined => {
        const found = variables.find((variable) => variable["name"] === variableName);
        return found ? str(found["value"]) : undefined;
      };
      // the clone step is the only container that is not given the platform's pointers: it only clones
      if (container["name"] !== "clone") {
        if (valueOf("NPM_CONFIG_REGISTRY") !== `http://${npmMirror.hostnames[0]}:${npmMirror.port}/`) fail("C15", `${name} does not point npm at the mirror`);
        const proxyUrl = internet ? `http://${proxy.hostnames[0]}:${proxyPort}` : undefined;
        for (const variableName of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) {
          if (valueOf(variableName) !== proxyUrl) fail("C15", `${name} does not point ${variableName} at this environment's proxy port (or sets it with no internet)`);
        }
        const nix = (valueOf("NIX_CONFIG") ?? "").split("\n").map((line) => line.trim());
        const substituters = nix.filter((line) => /substituters|public-keys/.test(line));
        if (!nix.includes("require-sigs = true") || !nix.includes("accept-flake-config = false") || !same(substituters, ["substituters = https://cache.nixos.org"])) {
          fail("C14", `${name}: nix must check signatures, refuse a flake's settings and use the one signed cache`);
        }
      }
      for (const variable of settings.env) {
        if (isReservedEnvName(variable.name)) fail("C15", `the variable ${variable.name} carries a name kept for the platform`);
      }
    }
  };
  checkPod("builder", builderPod);
  checkPod("sandbox", sandboxPod);

  // ── C1: no Secret in any file; the builder fetches through the gateway and holds no key ──
  const builderSpec = obj(builderPod["spec"]);
  for (const { path, object } of objects) {
    let references = 0;
    walk(object, (key) => {
      if (SECRET_KEYS.has(key)) references += 1;
    });
    if (references > 0) fail("C1", `${path} references a Secret; no generated file does (the builder fetches through the git gateway and holds no key)`);
  }
  const builderVolumes = [
    { name: "workspace", persistentVolumeClaim: { claimName: names.disk } },
    { name: "clone-home", emptyDir: { medium: "Memory", sizeLimit: "16Mi" } },
  ];
  if (!same(builderSpec["volumes"], builderVolumes)) fail("C1", "the builder mounts something other than its disk and a memory folder");
  for (const container of arr(builderSpec["containers"]).map(obj)) {
    if (container["ports"] !== undefined) fail("C19", "the builder opens a port");
    if (!same(container["volumeMounts"], [{ name: "workspace", mountPath: WORKSPACE_PATH }])) fail("C1", "the build step, which runs the repositories' own code, mounts more than the disk");
    if (container["envFrom"] !== undefined) fail("C1", "the builder reads variables from another object");
  }
  const cloneSteps = arr(builderSpec["initContainers"]).map(obj);
  const clone = cloneSteps[0];
  if (cloneSteps.length !== 1 || clone?.["name"] !== "clone") fail("C5", "the builder must have exactly one step before the build: the clone");
  if (clone?.["envFrom"] !== undefined) fail("C1", "the clone step reads variables from another object");
  if (!same(clone?.["volumeMounts"], [{ name: "workspace", mountPath: WORKSPACE_PATH }, { name: "clone-home", mountPath: "/tmp/clone-home" }])) {
    fail("C1", "the clone step mounts more than the disk and its memory folder");
  }
  if (!same(arr(clone?.["env"]).map((variable) => str(obj(variable)["name"])), ["BUILD_REPOS"])) fail("C5", "the clone step is given something besides its list of repositories");

  // ── C5, C9, C24: what the builder clones, and that a failure stops it ──────
  // a value is compared as the container gets it: Kubernetes turns "$$" into "$" (see literalEnvValue)
  const envOf = (container: Obj | undefined, variableName: string): string =>
    str(arr(container?.["env"]).map(obj).find((variable) => variable["name"] === variableName)?.["value"]).replace(/\$\$/g, "$");
  const build = arr(builderSpec["containers"]).map(obj)[0];
  if (arr(builderSpec["containers"]).length !== 1 || build?.["name"] !== "build") fail("C9", "the builder must have exactly one build step");
  const cloneScript = str(arr(clone?.["command"])[2]);
  const buildScript = str(arr(build?.["command"])[2]);
  const wanted = [
    { url: profile.repoUrl ?? "", branch: profile.defaultBranch ?? "", folder: (profile.workDir ?? "").replace(/^\/workspace\//, "") },
    ...(profile.auxRepos ?? []).map((aux) => ({ url: aux.url, branch: aux.defaultBranch ?? "", folder: aux.workDir.replace(/^\/workspace\//, "") })),
  ].map((repo) => {
    const [scope = ""] = gitScopeReposForProfile({ repoUrl: repo.url });
    // every address is the gateway's: the git host and repository path come after it
    return { ...repo, scope, line: `${repo.folder}|${repo.branch}|${gatewayBase}/${scope}.git` };
  });
  const cloneLines = envOf(clone, "BUILD_REPOS").split("\n");
  if (!same(cloneLines, wanted.map((repo) => repo.line)) || !sameSet(wanted.map((repo) => repo.scope), gitScopeReposForProfile(profile))) {
    fail("C5", "the builder's clone list is not exactly the profile's list of repositories, branches and folders");
  }
  const folders = wanted.map((repo) => repo.folder);
  if (envOf(build, "BUILD_FOLDERS") !== folders.join(" ") || envOf(build, "BUILD_MAIN_FOLDER") !== folders[0]) {
    fail("C24", "the folders the build keeps on the disk are not exactly the profile's");
  }
  if ((envOf(build, "EXTRA_BUILD_COMMANDS") || undefined) !== (settings.extraBuildCommands?.trim() ? settings.extraBuildCommands : undefined)) {
    fail("C5", "the extra build commands in the file are not the ones in the request");
  }
  for (const [what, script] of [["clone", cloneScript], ["build", buildScript]] as const) {
    if (!script.startsWith("set -euo pipefail\n") || SWALLOWED_FAILURE.test(script)) fail("C9", `in the ${what} script a failed step does not fail the build`);
    if (wanted.some((repo) => script.includes(repo.url) || script.includes(repo.scope))) fail("C5", `a repository address is written into the ${what} script; it may only arrive as a variable`);
  }
  const sum = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
  if (sum(cloneScript) !== REVIEWED_SCRIPTS.clone) fail("C5", "the clone script is not the reviewed one");
  if (sum(buildScript) !== REVIEWED_SCRIPTS.build) fail("C24", "the build script is not the reviewed one");
  // one clone, and every git call through the one fixed function that switches off logins, redirects,
  // every transport but plain http (to the gateway), hooks and file-watch programs. The function and
  // the git variables are held to their exact text: a setting with another value ("credential.helper=store")
  // or one more "-c" or GIT_ variable is refused. No ssh, no address in the script.
  const count = (piece: string): number => cloneScript.split(piece).length - 1;
  const gitVariables = [...new Set(cloneScript.match(/\bGIT_[A-Z_]+/g) ?? [])].sort();
  const gatewayOnly =
    count(CLONE_GIT_FUNCTION) === 1 &&
    count(CLONE_GIT_VARIABLES) === 1 &&
    count(" -c ") === 6 &&
    count("git_gw()") === 1 &&
    (cloneScript.match(/(?<![\w.\/-])git(?![\w-])/g) ?? []).length === 1 &&
    same(gitVariables, ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_TERMINAL_PROMPT"]);
  if ((cloneScript.match(/\bgit_gw clone\b/g) ?? []).length !== 1 || !gatewayOnly || /\bssh\b|https?:\/\//.test(cloneScript)) {
    fail("C5", "the clone script must clone in one place only, through the git gateway only: no login, no redirect, no other transport, no ssh, no hook");
  }
  if (FETCHES.test(buildScript)) fail("C5", "the build script fetches code itself; only the clone step may");
  const extraAt = buildScript.indexOf('bash -euo pipefail -c "$EXTRA_BUILD_COMMANDS"');
  if (extraAt < 0 || buildScript.lastIndexOf("\nonly_listed_folders\n") < extraAt || !buildScript.includes("is not on the profile's list")) {
    fail("C24", "the build does not check, after its last command, that the disk holds only the profile's folders");
  }
  if (obj(job?.["spec"])["activeDeadlineSeconds"] !== cluster.buildTimeoutSeconds) fail("C18", "the builder has no maximum build time, or not the platform's");

  // ── C25: the build note: on the builder Job only, for that Job, exactly the profile's repos ──
  const note = readUnverifiedGitBuildNote(obj(obj(job?.["metadata"])["annotations"])[BUILD_NOTE_ANNOTATION]);
  if (!note.ok) {
    fail("C25", "the builder Job carries no well-formed build note");
  } else {
    const { payload } = note;
    if (payload.job !== names.builder || payload.ns !== cluster.namespace || payload.env !== env) {
      fail("C25", "the build note is not for this environment's builder Job in the fixed namespace");
    }
    if (!same([...payload.repos].sort(), [...new Set(gitScopeReposForProfile(profile))].sort())) fail("C25", "the build note does not name exactly the profile's repositories");
    if (payload.exp - payload.iat > cluster.buildNoteDays * 86_400) fail("C25", "the build note works for longer than the platform allows");
  }
  for (const { path, object } of objects) {
    let notes = 0;
    walk(object, (key) => {
      if (key === BUILD_NOTE_ANNOTATION) notes += 1;
    });
    if (notes > (object === job ? 1 : 0)) fail("C25", `${path} carries a build note where only the builder Job itself may`);
  }

  // ── one disk, one snapshot number, one template name ───────────────────────
  const snapshotName = str(nameOf(snapshot));
  if (nameOf(disk) !== names.disk || nameOf(job) !== names.builder) fail("C8", "the disk or the builder does not carry its derived name");
  if (!new RegExp(`^${names.snapshotPrefix}-v[1-9]\\d*$`).test(snapshotName)) fail("C9", "the snapshot does not carry its derived name and number");
  if (obj(obj(snapshot?.["spec"])["source"])["persistentVolumeClaimName"] !== names.disk) fail("C9", "the snapshot is not taken of this environment's disk");
  const builderDisks = arr(builderSpec["volumes"]).map(obj).filter((volume) => volume["persistentVolumeClaim"] !== undefined);
  if (builderDisks.length !== 1 || obj(builderDisks[0]!["persistentVolumeClaim"])["claimName"] !== names.disk) fail("C24", "the builder does not write to this environment's own disk, and only to it");
  const claims = arr(obj(template?.["spec"])["volumeClaimTemplates"]).map(obj);
  for (const claim of [disk, claims[0]]) {
    const { dataSource: _snapshot, ...spec } = obj(claim?.["spec"]);
    if (!same(spec, { accessModes: ["ReadWriteOnce"], storageClassName: cluster.storageClass, resources: { requests: { storage: settings.diskSize } } })) {
      fail("C17", "a disk does not have the chosen size and the fixed storage class");
    }
  }
  if (claims.length !== 1 || !same(obj(claims[0]!["spec"])["dataSource"], { apiGroup: "snapshot.storage.k8s.io", kind: "VolumeSnapshot", name: snapshotName })) {
    fail("C9", "the template does not start from the one snapshot of this set");
  }
  if (nameOf(template) !== names.template || nameOf(template) !== profile.template) fail("C8", "the template's name is not the one the profile names");
  if (obj(template?.["spec"])["networkPolicyManagement"] !== "Unmanaged") fail("C21", 'the template does not set network management to "Unmanaged"');
  if (!same(obj(warmPool?.["spec"]), { replicas: settings.warmCount, sandboxTemplateRef: { name: names.template } }) || settings.warmCount > lists.warmCount.max) {
    fail("C8", "the warm pool does not point at this template with the requested count");
  }

  // ── C7: only the named ports ───────────────────────────────────────────────
  const sandboxContainers = arr(obj(sandboxPod["spec"])["containers"]).map(obj);
  const workspace = sandboxContainers[0];
  if (sandboxContainers.length !== 1 || arr(obj(sandboxPod["spec"])["initContainers"]).length > 0) fail("C11", "a sandbox must have exactly one container");
  const ports = arr(workspace?.["ports"]).map(obj);
  const wantedPorts = [WORKSPACE_SERVER_PORT, ...Object.values(settings.ports)].sort((a, b) => a - b);
  if (!same(ports.map((port) => port["containerPort"]).sort((a, b) => Number(a) - Number(b)), wantedPorts) || ports.some((port) => Object.keys(port).length !== 1)) {
    fail("C7", "the sandbox opens a port that is not the workspace server's or one named in the request");
  }
  if (!same(workspace?.["envFrom"], [{ configMapRef: { name: cluster.gitGatewayConfigMap } }])) fail("C5", "the sandbox does not take its git settings from the gateway's own ConfigMap, and only from it");
  const bootVolume = arr(obj(sandboxPod["spec"])["volumes"]).map(obj);
  if (bootVolume.length !== 1 || !same(Object.keys(bootVolume[0]!).sort(), ["configMap", "name"]) || obj(bootVolume[0]!["configMap"])["name"] !== names.bootSteps) {
    fail("C1", "a sandbox mounts something other than its boot script");
  }
  if (!same(Object.keys(obj(workspace?.["readinessProbe"])).filter((key) => /^(?:exec|httpGet|grpc|tcpSocket)$/.test(key)), ["tcpSocket"])) fail("C9", "the sandbox's readiness check does more than look at its port");
  const boot = obj(bootSteps?.["data"]);
  if (sum(str(boot["prebake.sh"])) !== REVIEWED_SCRIPTS.boot) fail("C5", "the boot script is not the reviewed one");
  if (!same(Object.keys(boot), ["prebake.sh"]) || FETCHES.test(str(boot["prebake.sh"]))) fail("C5", "the boot script fetches code or holds an extra file; git goes through the gateway after the claim");

  // ── C3, C6, C16: the one network object and the proxy's list ───────────────
  if (internet) {
    const wantedPolicy = {
      podSelector: { matchLabels: { [ENVIRONMENT_LABEL]: env } },
      policyTypes: ["Egress"],
      egress: [{ to: [{ podSelector: { matchLabels: proxy.podLabels } }], ports: [{ port: proxyPort, protocol: "TCP" }] }],
    };
    if (nameOf(policy) !== names.networkAddOn || !same(obj(policy?.["spec"]), wantedPolicy)) {
      fail("C3", "the network add-on must open one port, this environment's, to the proxy's pods, for this environment's pods, and nothing else");
    }
    if (proxyPort === null || proxyPort < cluster.proxyPorts.from || proxyPort > cluster.proxyPorts.to) fail("C6", "the proxy port is not one of the platform's range");
    const data = obj(proxyList?.["data"]);
    const listed = str(data["allow_hosts.txt"]).replace(/\n$/, "").split("\n");
    const refused = [...lists.refusedInternetHosts, ...cluster.gatewayGitHosts];
    if (!same(Object.keys(data).sort(), ["allow_hosts.txt", "port"]) || data["port"] !== String(proxyPort)) fail("C6", "the proxy list must hold the site names and this environment's port, and nothing else");
    // "<service>.<namespace>" is a name the cluster's own DNS answers
    const namespaces = [cluster.namespace, ...[gitGateway, npmMirror, proxy].flatMap((service) => service.hostnames.map((name) => name.split(".")[1] ?? ""))].filter(Boolean);
    for (const site of listed) {
      if (isInsideName(site, namespaces)) fail("C16", "the proxy list holds a name that can lead to an inside service or address");
      if (!DOMAIN_PATTERN.test(site) || INSIDE_SUFFIXES.some((suffix) => site.endsWith(suffix))) fail("C16", "the proxy list holds a line that is not one exact outside site name (a wildcard, an address, a port or an inside name)");
      if (refused.some((host) => site === host || site.endsWith(`.${host}`))) fail("C6", "the proxy list holds a git host; git goes through the gateway only");
    }
    if (!same(listed, domains)) fail("C6", "the proxy list is not exactly the sites the request names");
  } else if (proxyPort !== null) {
    fail("C6", "an environment with no internet holds a proxy port");
  }

  // ── C23: the nightly test only looks at files ──────────────────────────────
  const smoke = files.find((file) => file.path === `${env}/smoke-${env}.sh`)?.content ?? "";
  if (!smoke.split("\n").every((line) => SMOKE_LINES.some((shape) => shape.test(line)))) {
    fail("C23", "the nightly test does more than file checks; it must run nothing from the disk and need no Secret");
  }
  if (!sameSet(folders, smoke.match(/^for r in (.*); do$/m)?.[1]?.split(" ").map((folder) => folder.replace(/'/g, "")) ?? [])) {
    fail("C23", "the nightly test does not check exactly the profile's folders");
  }
  return problems;
}
