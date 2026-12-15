import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseAllDocuments, stringify } from "yaml";
import { BUILD_NOTE_ANNOTATION } from "./build-note.js";
import { checklistProblems } from "./checklist.js";
import { BUILDER_LABEL, ENVIRONMENT_LABEL, FINGERPRINT_ANNOTATION, generateEnvironmentFiles, type GeneratedFile } from "./generate.js";
import type { EnvironmentSettings } from "./settings.js";
import { TEST_CLUSTER, TEST_LISTS, TEST_NPM_MIRROR, testBuildNote, testSettings } from "./test-fixtures.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- the tests reach into generated YAML to break one thing at a time */

const PORT = 3200;
const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

function generated(settings: EnvironmentSettings = testSettings(), proxyPort: number | null = PORT) {
  const set = generateEnvironmentFiles({ settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, requestId: "req-1", proxyPort, buildNote: testBuildNote(settings) });
  const problems = (files: readonly GeneratedFile[] = set.files): string[] =>
    checklistProblems({ files, fingerprint: set.fingerprint, settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, proxyPort });
  /** The set with one YAML file changed, and its checksum made right again: only the rule under test may speak. */
  const withObject = (file: string, change: (object: any) => void): GeneratedFile[] =>
    set.files.map((entry) => {
      if (!entry.path.endsWith(file)) return entry;
      const object = parseAllDocuments(entry.content)[0]!.toJS();
      const before = JSON.stringify(object);
      change(object);
      // an edit that no longer finds its text would test nothing
      if (JSON.stringify(object) === before) throw new Error(`the test's edit of ${file} changed nothing`);
      const content = stringify(object, { lineWidth: 0 });
      return { path: entry.path, content, sha256: sha(content) };
    });
  const withText = (file: string, change: (text: string) => string): GeneratedFile[] =>
    set.files.map((entry) => {
      if (!entry.path.endsWith(file)) return entry;
      const content = change(entry.content);
      if (content === entry.content) throw new Error(`the test's edit of ${file} changed nothing`);
      return { path: entry.path, content, sha256: sha(content) };
    });
  return { set, problems, withObject, withText };
}

const TEMPLATE = "SandboxTemplate.acme-web-workspace-template.yaml";
const BUILDER = "Job.acme-web-golden-builder.yaml";
const DISK = "PersistentVolumeClaim.acme-web-golden-pvc.yaml";
const BOOT = "ConfigMap.prebake-acme-web.yaml";
const POLICY = "NetworkPolicy.sandbox-egress-env-acme-web.yaml";
const BUILDER_POLICY = "NetworkPolicy.sandbox-egress-bake-acme-web.yaml";
const SITES = "proxy-config-lines.txt";
const PORTS = "proxy-service-lines.txt";
const sandbox = (object: any): any => object.spec.podTemplate.spec;
const builder = (object: any): any => object.spec.template.spec;
const setEnv = (container: any, name: string, value: string): void => {
  container.env.find((variable: any) => variable.name === name).value = value;
};
const GATEWAY = "https://{name:git_gateway}";
const reposOf = (o: any): any => builder(o).initContainers[0].env.find((variable: any) => variable.name === "BUILD_REPOS");
const cloneScript = (o: any, change: (script: string) => string): void => {
  builder(o).initContainers[0].command[2] = change(builder(o).initContainers[0].command[2]);
};
/** The builder Job with another note on it. */
const withNote = (g: { withObject: (file: string, change: (object: any) => void) => GeneratedFile[] }, note: string): GeneratedFile[] =>
  g.withObject(BUILDER, (o) => (o.metadata.annotations[BUILD_NOTE_ANNOTATION] = note));
// built here so that no line of this file looks like a real token
const TOKEN_LIKE = ["gh", "p_"].join("") + "a".repeat(30);

describe("security checklist for a generated set", () => {
  it("passes what the generator writes: with internet, without, and with one repository", () => {
    expect(generated().problems()).toEqual([]);
    expect(generated(testSettings({ internet: { packageManagers: false, domains: [] } }), null).problems()).toEqual([]);
    expect(
      generated(testSettings({ repos: [{ url: "https://github.com/acme-org/shared-lib.git", branch: "main" }], extraBuildCommands: "npm run build" })).problems(),
    ).toEqual([]);
  });

  it("passes with an npm mirror in the cluster, and with no image digest in sight when the deploy repo holds it", () => {
    const settings = testSettings();
    const images = { golden: "registry.example.net/{project_id}/{name:image_golden}" };
    for (const cluster of [{ ...TEST_CLUSTER, services: { ...TEST_CLUSTER.services, npmMirror: TEST_NPM_MIRROR } }, { ...TEST_CLUSTER, images }]) {
      const set = generateEnvironmentFiles({ settings, lists: TEST_LISTS, cluster, requestId: "req-1", proxyPort: PORT, buildNote: testBuildNote(settings) });
      expect(checklistProblems({ files: set.files, fingerprint: set.fingerprint, settings, lists: TEST_LISTS, cluster, proxyPort: PORT })).toEqual([]);
    }
  });

  const broken: Array<[rule: string, what: string, files: (g: ReturnType<typeof generated>) => GeneratedFile[]]> = [
    ["C1", "a sandbox variable read from a Secret", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).containers[0].env.push({ name: "X", valueFrom: { secretKeyRef: { name: "s", key: "k" } } }))],
    ["C1", "a Secret mounted in a sandbox", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).volumes.push({ name: "s", secret: { secretName: "any" } }))],
    ["C1", "a git key mounted in the builder", (g) => g.withObject(BUILDER, (o) => {
      builder(o).volumes.push({ name: "git-key", secret: { secretName: "github-key" } });
      builder(o).initContainers[0].volumeMounts.push({ name: "git-key", mountPath: "/keys", readOnly: true });
    })],
    ["C1", "a token from a Secret in the clone step", (g) => g.withObject(BUILDER, (o) => builder(o).initContainers[0].env.push({ name: "GIT_TOKEN", valueFrom: { secretKeyRef: { name: "git", key: "token" } } }))],
    ["C1", "a cluster token mounted in the builder", (g) => g.withObject(BUILDER, (o) => builder(o).volumes.push({ name: "t", projected: { sources: [{ serviceAccountToken: { path: "token" } }] } }))],
    ["C1", "the clone step reading variables from another object", (g) => g.withObject(BUILDER, (o) => (builder(o).initContainers[0].envFrom = [{ configMapRef: { name: "git-settings" } }]))],
    ["C1", "the build step reading variables from another object", (g) => g.withObject(BUILDER, (o) => (builder(o).containers[0].envFrom = [{ configMapRef: { name: "git-settings" } }]))],
    ["C1", "a pull secret", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).imagePullSecrets = [{ name: "regcred" }]))],
    ["C1", "a Secret object in the set", (g) => g.withObject(BOOT, (o) => (o.kind = "Secret"))],
    ["C2", "the cluster token left on in a sandbox", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).automountServiceAccountToken = true))],
    ["C2", "the cluster token not switched off in the builder", (g) => g.withObject(BUILDER, (o) => delete builder(o).automountServiceAccountToken)],
    ["C3", "a second port on a network rule", (g) => g.withObject(POLICY, (o) => o.spec.egress[0].ports.push({ port: 443, protocol: "TCP" }))],
    ["C3", "a connection into a sandbox from anywhere", (g) => g.withObject(POLICY, (o) => (o.spec.ingress = [{}]))],
    ["C3", "a network rule that selects every pod", (g) => g.withObject(POLICY, (o) => (o.spec.podSelector = {}))],
    ["C3", "an extra file in the set", (g) => [...g.set.files, { path: "acme-web/k8s/golden/sandboxes/Service.extra.yaml", content: "kind: Service\n", sha256: sha("kind: Service\n") }]],
    ["C3", "no network rule for the builder", (g) => g.set.files.filter((file) => !file.path.endsWith(BUILDER_POLICY))],
    ["C3", "a connection into the builder", (g) => g.withObject(BUILDER_POLICY, (o) => (o.spec.ingress = [{}]))],
    ["C3", "a builder rule that leaves the way in unnamed", (g) => g.withObject(BUILDER_POLICY, (o) => (o.spec.policyTypes = ["Egress"]))],
    ["C3", "the sandbox on the builder's proxy port", (g) => g.withObject(POLICY, (o) => (o.spec.egress[1].ports[0].port = PORT + 1))],
    ["C3", "every pod of the gateway's namespace", (g) => g.withObject(POLICY, (o) => delete o.spec.egress[0].to[0].podSelector)],
    ["C3", "a file that holds another object than its name says", (g) => g.withObject(DISK, (o) => (o.metadata.name = "other-golden-pvc"))],
    ["C4", "cluster DNS in a sandbox", (g) => g.withObject(TEMPLATE, (o) => ((sandbox(o).dnsPolicy = "ClusterFirst"), delete sandbox(o).dnsConfig))],
    ["C4", "a real name server", (g) => g.withObject(BUILDER, (o) => (builder(o).dnsConfig.nameservers = ["192.0.2.53"]))],
    ["C4", "one more address in the hosts file", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).hostAliases.push({ ip: "192.0.2.99", hostnames: ["kubernetes.default.svc"] }))],
    ["C4", "a git host's address in a sandbox", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).hostAliases.push({ ip: "198.51.100.8", hostnames: ["github.com"] }))],
    ["C4", "a git host's address in the builder", (g) => g.withObject(BUILDER, (o) => builder(o).hostAliases.push({ ip: "198.51.100.8", hostnames: ["github.com"] }))],
    ["C4", "a direct address range", (g) => g.withObject(POLICY, (o) => (o.spec.egress[0].to = [{ ipBlock: { cidr: "0.0.0.0/0" } }]))],
    ["C5", "one more repository on the builder's clone list", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value += `\nother|main|${GATEWAY}/github.com/another-org/secret-repo.git`))],
    ["C5", "another branch than the profile's", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = reposOf(o).value.replace("|main|", "|other|")))],
    ["C5", "a clone address that skips the gateway", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = reposOf(o).value.replace(`${GATEWAY}/github.com/`, "https://github.com/")))],
    ["C5", "a clone address on another gateway", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = reposOf(o).value.replaceAll(GATEWAY, "https://git-gateway.example.org")))],
    ["C5", "a clone address over plain http", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = reposOf(o).value.replaceAll("https://{", "http://{")))],
    ["C5", "a clone script that trusts every CA the image has", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace(" -c http.sslCAInfo=/etc/git-gateway-ca/ca.crt", "")))],
    ["C5", "a clone script that skips the certificate check", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("http.sslVerify=true", "http.sslVerify=false")))],
    ["C5", "a clone script that allows plain http", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("protocol.https.allow=always", "protocol.http.allow=always")))],
    ["C1", "the gateway's CA mounted writable", (g) => g.withObject(BUILDER, (o) => delete builder(o).initContainers[0].volumeMounts[2].readOnly)],
    ["C1", "the gateway's CA in the build step as well", (g) => g.withObject(BUILDER, (o) => builder(o).containers[0].volumeMounts.push({ name: "git-gateway-ca", mountPath: "/etc/git-gateway-ca", readOnly: true }))],
    ["C1", "a CA from another ConfigMap", (g) => g.withObject(BUILDER, (o) => (builder(o).volumes[2].configMap.name = "other-ca"))],
    ["C1", "a second file from the CA's ConfigMap", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).volumes[1].configMap.items.push({ key: "token", path: "token" }))],
    ["C5", "a sandbox whose git reaches one host directly", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "GIT_CONFIG_VALUE_4", "https://github.example/"))],
    ["C5", "a sandbox whose git trusts another certificate", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "GIT_SSL_CAINFO", "/etc/ssl/certs/ca-certificates.crt"))],
    ["C5", "one more git setting in a sandbox", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).containers[0].env.push({ name: "GIT_SSL_NO_VERIFY", value: "1" }))],
    ["C5", "a clone address over ssh", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = reposOf(o).value.replace(`${GATEWAY}/github.com/`, "ssh://git@github.com/")))],
    ["C5", "one more variable on the clone step", (g) => g.withObject(BUILDER, (o) => builder(o).initContainers[0].env.push({ name: "GIT_ASKPASS", value: "/bin/echo" }))],
    ["C5", "a clone script with a saved-login helper", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("-c credential.helper= ", "-c credential.helper=store ")))],
    ["C5", "a clone script that follows redirects", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("http.followRedirects=false", "http.followRedirects=true")))],
    ["C5", "a clone script that allows every transport", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("protocol.allow=never", "protocol.allow=always")))],
    ["C5", "a clone script that runs the repository's hooks", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace(" -c core.hooksPath=/dev/null", "")))],
    ["C5", "a clone script that turns a setting back on afterwards", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace('git_gw clone --depth=1', 'git_gw -c protocol.allow=always clone --depth=1')))],
    ["C5", "a clone script that calls git directly", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace('git_gw clone --depth=1', 'git clone --depth=1')))],
    ["C5", "a clone script that reads a user git config", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace(" GIT_CONFIG_GLOBAL=/dev/null", "")))],
    ["C5", "a clone script that sets a git variable", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("cd \"$HOME\"\n", 'export GIT_CONFIG_PARAMETERS="\'protocol.allow=always\'"\ncd "$HOME"\n')))],
    ["C5", "a clone script that uses ssh", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("cd \"$HOME\"\n", 'export GIT_SSH_COMMAND="ssh -i /k"\ncd "$HOME"\n')))],
    ["C5", "a build script that fetches code", (g) => g.withObject(BUILDER, (o) => (builder(o).containers[0].command[2] += "\ngit clone https://example.com/x.git\n"))],
    ["C5", "a boot script that fetches code", (g) => g.withObject(BOOT, (o) => (o.data["prebake.sh"] += "\ngit fetch origin\n"))],
    ["C5", "a second step before the build", (g) => g.withObject(BUILDER, (o) => builder(o).initContainers.push({ ...builder(o).initContainers[0], name: "more" }))],
    ["C6", "a git host on the proxy list", (g) => g.withText(SITES, (text) => text.replaceAll(" pypi.org", " api.github.com pypi.org"))],
    ["C6", "a site the request does not name", (g) => g.withText(SITES, (text) => text.replace(" pypi.org", " pypi.org storage.example.org"))],
    ["C6", "a builder's registry on the sandboxes' list", (g) => g.withText(SITES, (text) => text.replace("dst_env_acme_web dstdomain -n ", "dst_env_acme_web dstdomain -n registry.npmjs.org "))],
    ["C6", "another environment's port in the proxy's lines", (g) => g.withText(SITES, (text) => text.replace("http_port 3200 ", "http_port 3204 "))],
    ["C6", "one more allow line", (g) => g.withText(SITES, (text) => `${text}http_access allow all\n`)],
    ["C6", "an allow line hidden behind a line break in a comment", (g) => g.withText(SITES, (text) => text.replace("its sandboxes\n", "its sandboxes\rhttp_access allow all\n"))],
    ["C6", "an allow line without the CONNECT and port checks", (g) => g.withText(SITES, (text) => text.replace("allow CONNECT SSL_ports", "allow"))],
    ["C6", "one more port of the proxy's Service", (g) => g.withText(PORTS, (text) => `${text}- { name: "any", port: 3128, targetPort: 3128, protocol: "TCP" }\n`)],
    ["C7", "a port the request does not name", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).containers[0].ports.push({ containerPort: 5432 }))],
    ["C7", "a port of the node", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).containers[0].ports[0].hostPort = 8888))],
    ["C8", "another namespace", (g) => g.withObject(TEMPLATE, (o) => (o.metadata.namespace = "default"))],
    ["C8", "a named service account", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).serviceAccountName = "runner"))],
    ["C8", "no runtime class", (g) => g.withObject(TEMPLATE, (o) => delete sandbox(o).runtimeClassName)],
    ["C8", "other machines", (g) => g.withObject(BUILDER, (o) => (builder(o).nodeSelector = { "example.com/pool": "default-pool" }))],
    ["C8", "no choice of machines", (g) => g.withObject(TEMPLATE, (o) => delete sandbox(o).nodeSelector)],
    ["C8", "a template under another name than the profile's", (g) => g.withObject(TEMPLATE, (o) => (o.metadata.name = "kata-workspace-template"))],
    ["C9", "a build step whose failure is swallowed", (g) => g.withObject(BUILDER, (o) => {
      builder(o).containers[0].command[2] = builder(o).containers[0].command[2].replace("pnpm install --frozen-lockfile;", "pnpm install --frozen-lockfile || true;");
    })],
    ["C9", "a script that does not stop on a failure", (g) => g.withObject(BUILDER, (o) => {
      builder(o).initContainers[0].command[2] = builder(o).initContainers[0].command[2].replace("set -euo pipefail\n", "");
    })],
    ["C9", "a template that starts from another snapshot", (g) => g.withObject(TEMPLATE, (o) => (o.spec.volumeClaimTemplates[0].spec.dataSource.name = "other-golden-snap-v1"))],
    ["C10", "a token in a variable", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "APP_MODE", TOKEN_LIKE))],
    ["C11", "a privileged sandbox", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).containers[0].securityContext.privileged = true))],
    ["C11", "a sandbox that runs as root", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).containers[0].securityContext.runAsUser = 0))],
    ["C11", "a builder that may gain privileges", (g) => g.withObject(BUILDER, (o) => (builder(o).containers[0].securityContext.allowPrivilegeEscalation = true))],
    ["C11", "an added capability", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).containers[0].securityContext.capabilities.add = ["NET_ADMIN"]))],
    ["C11", "a path of the node", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).volumes.push({ name: "node", hostPath: { path: "/" } }))],
    ["C11", "the node's network", (g) => g.withObject(BUILDER, (o) => (builder(o).hostNetwork = true))],
    ["C12", "service links left on", (g) => g.withObject(TEMPLATE, (o) => delete sandbox(o).enableServiceLinks)],
    ["C13", "an image named by a tag", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).containers[0].image = "registry.example.net/workspace:latest"))],
    ["C13", "another image, by digest", (g) => g.withObject(BUILDER, (o) => (builder(o).containers[0].image = `registry.example.net/other@sha256:${"b".repeat(64)}`))],
    ["C14", "nix signature checks off", (g) => g.withObject(TEMPLATE, (o) => {
      const nix = sandbox(o).containers[0].env.find((variable: any) => variable.name === "NIX_CONFIG");
      nix.value = nix.value.replace("require-sigs = true", "require-sigs = false");
    })],
    ["C14", "one more nix cache", (g) => g.withObject(BUILDER, (o) => {
      builder(o).containers[0].env.find((variable: any) => variable.name === "NIX_CONFIG").value += "extra-substituters = http://192.0.2.5\n";
    })],
    ["C15", "a second HTTPS_PROXY", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).containers[0].env.push({ name: "HTTPS_PROXY", value: "http://192.0.2.77:8080" }))],
    ["C15", "npm pointed at another registry", (g) => g.withObject(BUILDER, (o) => setEnv(builder(o).containers[0], "NPM_CONFIG_REGISTRY", "https://registry.example.org/"))],
    ["C15", "the proxy variable pointed at another port", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "HTTPS_PROXY", "http://192.0.2.12:3128"))],
    ["C15", "a sandbox that a claim may add variables to", (g) => g.withObject(TEMPLATE, (o) => (o.spec.envVarsInjectionPolicy = "Allowed"))],
    ["C6", "a wildcard on the proxy list", (g) => g.withText(SITES, (text) => text.replaceAll(" pypi.org", " .pypi.org"))],
    ["C6", "an address on the proxy list", (g) => g.withText(SITES, (text) => text.replaceAll(" pypi.org", " 192.0.2.80 pypi.org"))],
    ["C17", "no limit on what it may write to its node's disk", (g) => g.withObject(TEMPLATE, (o) => delete sandbox(o).containers[0].resources.limits["ephemeral-storage"])],
    ["C17", "no memory limit", (g) => g.withObject(TEMPLATE, (o) => delete sandbox(o).containers[0].resources.limits.memory)],
    ["C17", "no limits on the clone step", (g) => g.withObject(BUILDER, (o) => delete builder(o).initContainers[0].resources.limits)],
    ["C18", "no maximum build time", (g) => g.withObject(BUILDER, (o) => delete o.spec.activeDeadlineSeconds)],
    ["C18", "a builder Job that removes itself", (g) => g.withObject(BUILDER, (o) => (o.spec.ttlSecondsAfterFinished = 3600))],
    ["C19", "a port on the builder", (g) => g.withObject(BUILDER, (o) => (builder(o).containers[0].ports = [{ containerPort: 9000 }]))],
    ["C20", "a file changed after its checksum was taken", (g) => g.set.files.map((file) => (file.path.endsWith(TEMPLATE) ? { ...file, content: `${file.content}\n# edited\n` } : file))],
    ["C20", "a file from another set", (g) => g.withObject(TEMPLATE, (o) => (o.metadata.annotations[FINGERPRINT_ANNOTATION] = "0".repeat(64)))],
    ["C21", "network management left to the controller", (g) => g.withObject(TEMPLATE, (o) => delete o.spec.networkPolicyManagement)],
    ["C22", "no environment label on the sandbox pod", (g) => g.withObject(TEMPLATE, (o) => delete o.spec.podTemplate.metadata.labels[ENVIRONMENT_LABEL])],
    ["C22", "no builder label on the builder pod", (g) => g.withObject(BUILDER, (o) => delete o.spec.template.metadata.labels[BUILDER_LABEL])],
    ["C22", "no egress class on the sandbox pod: the cluster's rule for name lookups would select it", (g) => g.withObject(TEMPLATE, (o) => delete o.spec.podTemplate.metadata.labels["example.com/egress"])],
    ["C22", "another class's label on the sandbox pod", (g) => g.withObject(TEMPLATE, (o) => (o.spec.podTemplate.metadata.labels["example.com/egress"] = "bake-acme-web"))],
    ["C22", "a label that a shared network rule selects by", (g) => g.withObject(BUILDER, (o) => (o.spec.template.metadata.labels.app = "sandbox-router"))],
    ["C24", "one more folder kept on the disk", (g) => g.withObject(BUILDER, (o) => setEnv(builder(o).containers[0], "BUILD_FOLDERS", "web shared other"))],
    ["C24", "no folder check after the last build command", (g) => g.withObject(BUILDER, (o) => {
      const script: string = builder(o).containers[0].command[2];
      builder(o).containers[0].command[2] = script.slice(0, script.lastIndexOf("only_listed_folders\n")) + script.slice(script.lastIndexOf("only_listed_folders\n") + "only_listed_folders\n".length);
    })],
    ["C24", "a builder that writes to another disk", (g) => g.withObject(BUILDER, (o) => (builder(o).volumes[0].persistentVolumeClaim.claimName = "other-golden-pvc"))],
    ["C25", "no build note on the builder Job", (g) => g.withObject(BUILDER, (o) => delete o.metadata.annotations[BUILD_NOTE_ANNOTATION])],
    ["C25", "a build note that is not one", (g) => withNote(g, "a.b.c")],
    ["C25", "a note for another Job", (g) => withNote(g, testBuildNote(testSettings(), { job: "other-golden-builder" }))],
    ["C25", "a note for another namespace", (g) => withNote(g, testBuildNote(testSettings(), { namespace: "default" }))],
    ["C25", "a note for another environment", (g) => withNote(g, testBuildNote(testSettings(), { environment: "other-env" }))],
    ["C25", "a note with one more repository", (g) => withNote(g, testBuildNote(testSettings(), { repos: ["git.example.net/acme/web", "github.com/acme-org/shared-lib", "github.com/another-org/secret-repo"] }))],
    ["C25", "a note with one repository less", (g) => withNote(g, testBuildNote(testSettings(), { repos: ["git.example.net/acme/web"] }))],
    ["C25", "a note that works for longer than the platform allows", (g) => withNote(g, testBuildNote(testSettings(), { days: TEST_CLUSTER.buildNoteDays + 1 }))],
    ["C25", "a note on the builder pod as well", (g) => g.withObject(BUILDER, (o) => (o.spec.template.metadata.annotations = { [BUILD_NOTE_ANNOTATION]: o.metadata.annotations[BUILD_NOTE_ANNOTATION] }))],
    ["C25", "a note on the sandbox template", (g) => g.withObject(TEMPLATE, (o) => (o.metadata.annotations[BUILD_NOTE_ANNOTATION] = testBuildNote(testSettings())))],
    ["C26", "a value for the deploy repo to fill in, in a variable", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "APP_MODE", "{sql_ip:main}"))],
    ["C26", "the platform's own word with another key", (g) => g.withObject(BUILDER, (o) => builder(o).containers[0].env.unshift({ name: "X", value: "x{name:other}" }))],
  ];

  it.each(broken)("%s refuses %s", (rule, _what, files) => {
    const g = generated();
    const problems = g.problems(files(g));
    // an edited script is also refused by its checksum; the rule itself must see it too
    expect(problems.filter((problem) => problem.startsWith(`${rule}: `) && !problem.endsWith("is not the reviewed one"))).not.toEqual([]);
  });

  const openings: Array<[what: string, file: string, change: (object: any) => void]> = [
    ["a volume of another kind on the builder", BUILDER, (o) => builder(o).volumes.push({ name: "x", csi: { driver: "secrets-store.csi.k8s.io" } })],
    ["another ConfigMap in the build step", BUILDER, (o) => {
      builder(o).volumes.push({ name: "x", configMap: { name: "other" } });
      builder(o).containers[0].volumeMounts.push({ name: "x", mountPath: "/x" });
    }],
    ["the clone step's home in the build step", BUILDER, (o) => builder(o).containers[0].volumeMounts.push({ name: "clone-home", mountPath: "/x" })],
    ["a clone step that runs git in a folder left on the disk", BUILDER, (o) => cloneScript(o, (script) => script.replace('    rm -rf -- "$WORKSPACE/$folder"\n', ""))],
    ["a clone step that goes on after a repository could not be cloned", BUILDER, (o) => cloneScript(o, (script) => script.replace("could not be cloned\"; exit 1;", "could not be cloned\"; break;"))],
    ["a clone step that mounts another folder", BUILDER, (o) => builder(o).initContainers[0].volumeMounts.push({ name: "workspace", mountPath: "/x" })],
    ["a build that looks for fewer key files", BUILDER, (o) => (builder(o).containers[0].command[2] = builder(o).containers[0].command[2].replace("-name id_rsa -o ", ""))],
    ["variables from another object in the clone step", BUILDER, (o) => (builder(o).initContainers[0].envFrom = [{ configMapRef: { name: "x" } }])],
    ["a host port on the clone step", BUILDER, (o) => (builder(o).initContainers[0].ports = [{ containerPort: 1, hostPort: 1 }])],
    ["no system call filter", TEMPLATE, (o) => (sandbox(o).containers[0].securityContext.seccompProfile.type = "Unconfined")],
    ["group 0", TEMPLATE, (o) => (sandbox(o).securityContext = { fsGroup: 0 })],
    ["one process space for the pod", TEMPLATE, (o) => (sandbox(o).shareProcessNamespace = true)],
    ["a command at start", TEMPLATE, (o) => (sandbox(o).containers[0].lifecycle = { postStart: { exec: { command: ["sh"] } } })],
    ["a readiness check that runs a command", TEMPLATE, (o) => (sandbox(o).containers[0].readinessProbe = { exec: { command: ["sh"] } })],
    ["a second ConfigMap in the sandbox", TEMPLATE, (o) => sandbox(o).volumes.push({ name: "x", configMap: { name: "other" } })],
    ["another ConfigMap as the boot script", TEMPLATE, (o) => (sandbox(o).volumes[0].configMap.name = "other")],
    ["a bigger disk of another class", DISK, (o) => (o.spec = { ...o.spec, storageClassName: "x", resources: { requests: { storage: "9999Gi" } } })],
    ["a priority class", TEMPLATE, (o) => (sandbox(o).priorityClassName = "system-node-critical")],
    ["a CPU limit that is not the chosen size", TEMPLATE, (o) => (sandbox(o).containers[0].resources.limits.cpu = "1000")],
    ["a value Kubernetes would fill in", TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "APP_MODE", "$(HOSTNAME)")],
    ["a boot script that does more", BOOT, (o) => (o.data["prebake.sh"] += "id\n")],
  ];
  it.each(openings)("refuses %s", (_what, file, change) => {
    const g = generated();
    expect(g.problems(g.withObject(file, change))).not.toEqual([]);
  });

  it("does not refuse legal requests: odd folder names, typed dollar signs, nothing optional", () => {
    const repo = (folder: string) => ({ url: "https://github.com/acme-org/shared-lib.git", branch: "feature/a.b-c", folder });
    for (const folder of ["curl", "node-wget", "wget.js", "no", "a.b_c"]) expect(generated(testSettings({ repos: [repo(folder)] })).problems()).toEqual([]);
    const typed = "echo $$ $(id) ${HOME} 'a' \"b\"\nünï ✓";
    expect(generated(testSettings({ extraBuildCommands: typed, env: [{ name: "N", value: "$(X) $$" }] })).problems()).toEqual([]);
    expect(generated(testSettings({ ports: {}, env: [], steps: [], warmCount: 0 })).problems()).toEqual([]);
  });

  it("refuses a site that is a service in one of the platform's own namespaces, an address or a wildcard", () => {
    for (const site of ["claw.sandboxes", "web.git-gateway", "192.0.2.80", ".example.com"]) {
      const problems = generated(testSettings({ internet: { packageManagers: false, domains: [site] } })).problems();
      expect(problems.some((problem) => problem.startsWith("C16: "))).toBe(true);
    }
  });

  it("refuses settings whose own text holds something the deploy repo fills in, even if they got past the form", () => {
    const problems = generated(testSettings({ extraBuildCommands: "curl http://{sql_ip:main}/" })).problems();
    expect(problems.filter((problem) => problem.startsWith("C26: "))).toHaveLength(2);
    expect(generated(testSettings({ extraBuildCommands: "echo {name:git_gateway}" })).problems().join()).toContain("a value the person typed holds something");
  });

  it("covers every rule of the list that can be read from a file", () => {
    const covered = new Set(broken.map(([rule]) => rule));
    const all = Array.from({ length: 26 }, (_, index) => `C${index + 1}`);
    // C16 (a site that leads inside) is about the request's own sites and has its own test above; C23 is no longer a rule
    expect(all.filter((rule) => !covered.has(rule))).toEqual(["C16", "C23"]);
  });

  it("never repeats a variable's value or a repository address in a problem", () => {
    const g = generated();
    const problems = g.problems(g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "APP_MODE", TOKEN_LIKE))).join("\n");
    expect(problems).not.toContain(TOKEN_LIKE);
    expect(problems).not.toContain("acme-org");
  });

  it("no pod is told where a git host is, and every pod names the runtime class", () => {
    const { set } = generated();
    const read = (file: string): any => parseAllDocuments(set.files.find((entry) => entry.path.endsWith(file))!.content)[0]!.toJS();
    expect(builder(read(BUILDER)).hostAliases).toEqual(sandbox(read(TEMPLATE)).hostAliases);
    expect(JSON.stringify(set.files)).not.toMatch(/198\.51\.100\.|ssh\.git\.example\.net/);
    expect(builder(read(BUILDER)).runtimeClassName).toBe("sandbox-vm");
    expect(sandbox(read(TEMPLATE)).runtimeClassName).toBe("sandbox-vm");
  });

  it("says so, instead of throwing, when a file cannot be read", () => {
    const g = generated();
    expect(g.problems(g.withText(TEMPLATE, () => "kind: [unclosed\n"))).not.toEqual([]);
  });
});
