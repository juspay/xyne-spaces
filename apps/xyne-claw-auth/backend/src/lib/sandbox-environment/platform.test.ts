import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { orgsSetUpByHand, parseSandboxEnvironmentPlatform } from "./platform.js";
import { TEST_CLAW_ORG, TEST_PLATFORM_FILE } from "./test-fixtures.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- the tests break one value of a parsed file at a time */

const folder = new URL("../../../../../../claw-deployments/kata-infra/generated-environments/", import.meta.url);
const json = async (file: string): Promise<unknown> => JSON.parse(await readFile(new URL(file, folder), "utf8"));

describe("the platform file that ships in this repo", () => {
  it("offers the form, and generates nothing until an operator fills in the cluster part", async () => {
    const platform = parseSandboxEnvironmentPlatform(await json("platform.json"));
    expect(platform.listProblems).toEqual([]);
    expect(platform.lists).not.toBeNull();
    expect(platform.cluster).toBeNull();
    expect(platform.clusterProblems).not.toEqual([]);
  });

  it("the example of a filled-in file is one this code accepts", async () => {
    const { _about: _note, ...example } = (await json("platform.example.json")) as Record<string, unknown>;
    const platform = parseSandboxEnvironmentPlatform(example);
    expect([...platform.listProblems, ...platform.clusterProblems]).toEqual([]);
    expect(platform.cluster).not.toBeNull();
  });

  it("takes a file with the private deployment file's exact keys (its values are made up here)", async () => {
    const { _about: _note, ...example } = (await json("platform.example.json")) as any;
    // every key of the cluster part as the private file has it; the machines' label is the deployment's own name
    const keys = (value: unknown, at: string): string[] =>
      value !== null && typeof value === "object" && !Array.isArray(value) ? Object.entries(value).flatMap(([key, inner]) => keys(inner, at ? `${at}.${key}` : key)) : [at];
    const [label] = Object.keys(example.cluster.scheduling.nodeSelector);
    expect(keys(example.cluster, "")).toEqual([
      "namespace",
      "storageClass",
      "snapshotClass",
      "runtimeClass",
      `scheduling.nodeSelector.${label}`,
      "scheduling.tolerations",
      "egressLabel",
      "reservedNames",
      "deployFolder",
      "images.golden",
      "buildTimeoutSeconds",
      "gatewayGitHosts",
      "gatewayOrgsSetUpByHand",
      ...["sshHost", "sshPort", "sshUser", "keys.EXAMPLE-claw-org-id.secretName", "keys.EXAMPLE-claw-org-id.privateKeyItem", "knownHosts"].map((key) => `builderGitHosts.github.com.${key}`),
      "gitGatewayCa.configMap",
      "gitGatewayCa.key",
      "services.gitGateway.address",
      "services.gitGateway.port",
      "services.proxy.address",
    ]);
    const platform = parseSandboxEnvironmentPlatform(example);
    expect(platform.clusterProblems).toEqual([]);
    expect(platform.cluster?.gatewayOrgsSetUpByHand).toEqual([]);
  });

  it("both public files say that no org's token was put on the gateway by hand: the first request for an org brings it", async () => {
    for (const name of ["platform.json", "platform.example.json"]) {
      const file = (await json(name)) as { cluster: { gatewayOrgsSetUpByHand: string[] } };
      expect([name, file.cluster.gatewayOrgsSetUpByHand]).toEqual([name, []]);
    }
  });

  it("the public files hold no real address, project or image: documentation ranges, made-up names and placeholders only", async () => {
    const text = `${await readFile(new URL("platform.json", folder), "utf8")}${await readFile(new URL("platform.example.json", folder), "utf8")}`;
    for (const address of text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) ?? []) expect(address).toMatch(/^(?:192\.0\.2|198\.51\.100|203\.0\.113)\./);
    expect(text).not.toMatch(/gcr\.io|pkg\.dev|\.internal\b/);
  });

  it("refuses a cluster part with no runtime class, no list of reserved names, no git host or no builder git hosts", () => {
    const { runtimeClass: _class, ...noClass } = TEST_PLATFORM_FILE.cluster;
    expect(parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster: noClass }).clusterProblems.join()).toContain("cluster.runtimeClass");
    const { reservedNames: _names, ...noNames } = TEST_PLATFORM_FILE.cluster;
    expect(parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster: noNames }).clusterProblems.join()).toContain("cluster.reservedNames");
    const problemsOf = (cluster: Record<string, unknown>): string => parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster }).clusterProblems.join();
    expect(problemsOf({ ...TEST_PLATFORM_FILE.cluster, gatewayGitHosts: [] })).toContain("cluster.gatewayGitHosts");
    const { builderGitHosts: _builder, ...noBuilder } = TEST_PLATFORM_FILE.cluster;
    expect(problemsOf(noBuilder)).toContain("cluster.builderGitHosts");
    // a file that still has the build notes' setting says so, instead of leaving it unread
    expect(problemsOf({ ...TEST_PLATFORM_FILE.cluster, buildNoteDays: 90 })).toContain('Unrecognized key: "buildNoteDays"');
    // the old git-key settings are refused by name, so a file that still has them says so
    const { gatewayGitHosts: _hosts, ...noHosts } = TEST_PLATFORM_FILE.cluster;
    const old = problemsOf({ ...noHosts, gitHosts: { "github.com": { sshHost: "github.com", secretName: "github-key" } } });
    expect(old).toContain("gitHosts");
    expect(old).toContain("cluster.gatewayGitHosts");
  });

  const problemsWith = (change: (file: any) => void): string => {
    const file = structuredClone(TEST_PLATFORM_FILE) as any;
    change(file);
    const platform = parseSandboxEnvironmentPlatform(file);
    const problems = [...platform.listProblems, ...platform.clusterProblems].join();
    expect(platform.lists === null || platform.cluster === null).toBe(problems !== "");
    return problems;
  };

  it("logins set up by hand name the one Claw org they are for, and count for that org only", () => {
    const platform = parseSandboxEnvironmentPlatform(TEST_PLATFORM_FILE);
    expect(orgsSetUpByHand(platform.cluster!, TEST_CLAW_ORG)).toEqual(["github.com/by-hand-org"]);
    for (const other of ["org-2", ""]) expect(orgsSetUpByHand(platform.cluster!, other)).toEqual([]);
    expect(problemsWith((file) => delete file.cluster.gatewayLoginsClawOrg)).toContain("cluster.gatewayLoginsClawOrg");
    expect(problemsWith((file) => (file.cluster.gatewayLoginsClawOrg = "not an id"))).toContain("cluster.gatewayLoginsClawOrg");
    // with none set up by hand there is nobody to name
    expect(problemsWith((file) => { file.cluster.gatewayOrgsSetUpByHand = []; delete file.cluster.gatewayLoginsClawOrg; })).toBe("");
  });

  it("refuses a file that still has a value for sites, ports or network rules, by name: they are the cluster's own config's, and nothing here may look as if it set them", () => {
    for (const key of ["packageManagerDomains", "builderDomains", "refusedInternetHosts", "allowedInternetDomains"]) {
      expect([key, problemsWith((file) => (file.lists[key] = []))]).toEqual([key, expect.stringContaining(`Unrecognized key: "${key}"`)]);
    }
    expect(problemsWith((file) => (file.cluster.proxyPorts = { from: 3200, to: 3299 }))).toContain('Unrecognized key: "proxyPorts"');
    for (const service of ["router", "npmMirror"]) expect(problemsWith((file) => (file.cluster.services[service] = { address: "192.0.2.11" }))).toContain(`Unrecognized key: "${service}"`);
    for (const key of ["podPort", "namespace", "podLabels"]) expect(problemsWith((file) => (file.cluster.services.gitGateway[key] = "x"))).toContain(`Unrecognized key: "${key}"`);
    for (const key of ["port", "namespace", "podLabels"]) expect(problemsWith((file) => (file.cluster.services.proxy[key] = "x"))).toContain(`Unrecognized key: "${key}"`);
  });

  it("refuses a size that does not say how much of the node's disk a pod may fill", () => {
    for (const who of ["sandbox", "builder"] as const) {
      expect(problemsWith((file) => delete (file.lists.resourceSizes.standard[who].limits as Record<string, string>)["ephemeral-storage"])).toContain("ephemeral-storage");
    }
  });

  it("refuses machines without a label, and a memory request below the limit", () => {
    expect(problemsWith((file) => (file.cluster.scheduling.nodeSelector = {}))).toContain("cluster.scheduling.nodeSelector");
    expect(problemsWith((file) => (file.lists.resourceSizes.standard.sandbox.requests.memory = "2Gi"))).toContain("the memory request must equal the memory limit");
  });

  it("takes an address, an image or a machine label that the deploy repo fills in, and only a listed word", () => {
    expect(problemsWith(() => undefined)).toBe("");
    expect(problemsWith((file) => (file.lists.placeholderWords = ["project_id"]))).toContain('"name:" is not on this list');
    expect(problemsWith((file) => (file.cluster.services.proxy.address = "{sql_ip:main}x"))).toContain("cluster.services.proxy.address");
    expect(problemsWith((file) => (file.cluster.images.golden = "registry.example.net/{project_id}/{name:image_golden}"))).toBe("");
    expect(problemsWith((file) => (file.cluster.images.golden = `registry.example.net/golden:v1.2-RC@sha256:${"a".repeat(64)}`))).toBe("");
    for (const image of ["registry.example.net/golden:latest", "registry.example.net/golden:{name:tag}", "{name:image}", "registry.example.net/{name:image}:latest"]) {
      expect(problemsWith((file) => (file.cluster.images.golden = image))).toContain("cluster.images.golden");
    }
  });

  it("needs the list of orgs set up on the gateway by hand: each <host>/<org>, on a host the gateway serves", () => {
    expect(problemsWith((file) => delete file.cluster.gatewayOrgsSetUpByHand)).toContain("cluster.gatewayOrgsSetUpByHand");
    // no org set up by hand is a statement too; the test platform serves git.example.net and github.com
    for (const orgs of [[], ["github.com/acme-corp"], ["github.com/acme", "git.example.net/proj_1"]]) {
      expect([orgs, problemsWith((file) => (file.cluster.gatewayOrgsSetUpByHand = orgs))]).toEqual([orgs, ""]);
    }
    for (const org of ["acme", "github.com", "github.com/", "github.com/Acme", "github.com/acme/web", "github.com/ac_me", "git.example.net/~someone", "https://github.com/acme", ""]) {
      expect([org, problemsWith((file) => (file.cluster.gatewayOrgsSetUpByHand = [org]))]).toEqual([org, expect.stringContaining("cluster.gatewayOrgsSetUpByHand.0: must be")]);
    }
    for (const org of ["code.example.com/proj", "example.net/proj", "sub.git.example.net/proj"]) {
      expect([org, problemsWith((file) => (file.cluster.gatewayOrgsSetUpByHand = [org]))]).toEqual([org, `cluster.gatewayOrgsSetUpByHand: ${org} is not on a host of gatewayGitHosts`]);
    }
  });

  it("takes how a builder clones from each git host, and no address, port, key or host key it could be misled by", () => {
    const github = (change: (host: any) => void): string => problemsWith((file) => change(file.cluster.builderGitHosts["github.com"]));
    // none at all is a statement too: then every request is refused
    expect(problemsWith((file) => (file.cluster.builderGitHosts = {}))).toBe("");
    expect(github((host) => (host.sshPort = 22))).toContain("cluster.builderGitHosts.github.com.sshPort: must be 443");
    for (const sshHost of ["192.0.2.7", "github", "ssh.github.com:443", "SSH.github.com", "{name:git}"]) expect([sshHost, github((host) => (host.sshHost = sshHost))]).toEqual([sshHost, expect.stringContaining("cluster.builderGitHosts.github.com.sshHost")]);
    // a name outside its git host would be open to a sandbox that asks for it
    expect(
      github((host) => {
        host.sshHost = "ssh.example.org";
        host.knownHosts = ["[ssh.example.org]:443 ssh-ed25519 AAAATESTONLYNOTAREALHOSTKEYother"];
      }),
    ).toBe("cluster.builderGitHosts.github.com.sshHost: must be github.com or a name under it");
    const key = "AAAATESTONLYNOTAREALHOSTKEYgithub";
    for (const line of [`ssh.github.com ssh-ed25519 ${key}`, `* ssh-ed25519 ${key}`, `[ssh.github.com]:443,* ssh-ed25519 ${key}`, `@cert-authority [ssh.github.com]:443 ssh-ed25519 ${key}`, `[ssh.example.org]:443 ssh-ed25519 ${key}`, `[ssh.github.com]:443 ssh-dss ${key}`, `[ssh.github.com]:443 ssh-ed25519 ${key}\n* ssh-ed25519 ${key}`, `[ssh.github.com]:443 ssh-ed25519 ${key} note`, "[ssh.github.com]:443 ssh-ed25519", ""]) {
      expect([line, github((host) => (host.knownHosts = [line]))]).toEqual([line, expect.stringContaining('cluster.builderGitHosts.github.com.knownHosts.0: must be "[ssh.github.com]:443 <key type> <public key>"')]);
    }
    expect(github((host) => (host.knownHosts = []))).toContain("cluster.builderGitHosts.github.com.knownHosts");
    // whose key it is must be said, for each Claw org: a file that still names one key for everyone is refused
    expect(github((host) => delete host.keys)).toContain("cluster.builderGitHosts.github.com.keys");
    expect(github((host) => (host.secretName = "github-key"))).toContain('Unrecognized key: "secretName"');
    expect(github((host) => (host.keys = { "*": host.keys["org-1"] }))).toContain("cluster.builderGitHosts.github.com.keys");
    expect(github((host) => (host.keys = {}))).toBe("");
    // and no Secret is two orgs' key, on one host or on two
    for (const other of ["github-key", "example-git-key"]) expect([other, github((host) => (host.keys["org-2"] = { secretName: other, privateKeyItem: "other" }))]).toEqual([other, `cluster.builderGitHosts: Secret ${other} is named for two organizations; each needs a Secret of its own`]);
    expect(github((host) => (host.keys["org-2"] = { secretName: "org-2-github-key", privateKeyItem: "id" }))).toBe("");
    // the file names the key's place and has no field for the key itself
    expect(github((host) => (host.privateKey = "x"))).toContain('Unrecognized key: "privateKey"');
    expect(problemsWith((file) => (file.cluster.gatewayGitHosts = ["github.com"]))).toBe("cluster.builderGitHosts.git.example.net: the git gateway does not serve this host (gatewayGitHosts)");
  });
});
