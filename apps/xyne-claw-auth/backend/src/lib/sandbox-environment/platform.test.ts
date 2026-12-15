import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parseSandboxEnvironmentPlatform } from "./platform.js";
import { TEST_PLATFORM_FILE } from "./test-fixtures.js";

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

  it("the public files hold no real address, project or image: documentation ranges, made-up names and placeholders only", async () => {
    const text = `${await readFile(new URL("platform.json", folder), "utf8")}${await readFile(new URL("platform.example.json", folder), "utf8")}`;
    for (const address of text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) ?? []) expect(address).toMatch(/^(?:192\.0\.2|198\.51\.100|203\.0\.113)\./);
    expect(text).not.toMatch(/gcr\.io|pkg\.dev|\.internal\b/);
  });

  it("refuses a cluster part with no runtime class, no list of reserved names, no git host or no build-note lifetime", () => {
    const { runtimeClass: _class, ...noClass } = TEST_PLATFORM_FILE.cluster;
    expect(parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster: noClass }).clusterProblems.join()).toContain("cluster.runtimeClass");
    const { reservedNames: _names, ...noNames } = TEST_PLATFORM_FILE.cluster;
    expect(parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster: noNames }).clusterProblems.join()).toContain("cluster.reservedNames");
    const problemsOf = (cluster: Record<string, unknown>): string => parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster }).clusterProblems.join();
    expect(problemsOf({ ...TEST_PLATFORM_FILE.cluster, gatewayGitHosts: [] })).toContain("cluster.gatewayGitHosts");
    const { buildNoteDays: _days, ...noDays } = TEST_PLATFORM_FILE.cluster;
    expect(problemsOf(noDays)).toContain("cluster.buildNoteDays");
    // no note may work longer than the library allows (366 days), and none for less than a day
    expect(problemsOf({ ...TEST_PLATFORM_FILE.cluster, buildNoteDays: 367 })).toContain("cluster.buildNoteDays");
    expect(problemsOf({ ...TEST_PLATFORM_FILE.cluster, buildNoteDays: 0 })).toContain("cluster.buildNoteDays");
    expect(problemsOf({ ...TEST_PLATFORM_FILE.cluster, buildNoteDays: 366 })).toBe("");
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

  it("refuses a service with no pod labels: an empty selector would open its port to every pod", () => {
    for (const service of ["router", "gitGateway", "proxy"]) {
      expect(problemsWith((file) => (file.cluster.services[service].podLabels = {}))).toContain(`cluster.services.${service}.podLabels`);
    }
  });

  it("refuses a size that does not say how much of the node's disk a pod may fill", () => {
    for (const who of ["sandbox", "builder"] as const) {
      expect(problemsWith((file) => delete (file.lists.resourceSizes.standard[who].limits as Record<string, string>)["ephemeral-storage"])).toContain("ephemeral-storage");
    }
  });

  it("refuses machines without a label, one proxy port, and a memory request below the limit", () => {
    expect(problemsWith((file) => (file.cluster.scheduling.nodeSelector = {}))).toContain("cluster.scheduling.nodeSelector");
    expect(problemsWith((file) => (file.cluster.proxyPorts = { from: 3200, to: 3200 }))).toContain("at least two ports");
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

  it("refuses a package host that is open to a sandbox and closed to it at once", () => {
    expect(problemsWith((file) => file.lists.packageManagerDomains.push("npmjs.org"))).toContain("npmjs.org is also on refusedInternetHosts");
  });
});
