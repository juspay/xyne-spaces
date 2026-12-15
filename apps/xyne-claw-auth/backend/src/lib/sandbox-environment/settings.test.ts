import { describe, expect, it } from "vitest";
import { allowedDomains, builderAllowedDomains, parseEnvironmentSettings } from "./settings.js";
import { TEST_LISTS, testSettings } from "./test-fixtures.js";

const problems = (overrides: Record<string, unknown>): string[] => {
  const result = parseEnvironmentSettings({ ...testSettings(), ...overrides }, TEST_LISTS);
  return result.ok ? [] : result.problems;
};

describe("a request's settings", () => {
  it("takes every step the form can make, with its empty optional fields", () => {
    const steps = [
      { type: "install", packages: ["postgres"] },
      { type: "install", packages: [], cmd: "" },
      { type: "services", cmd: "docker compose up -d" },
      { type: "run", label: "migrate", cmd: "npm run migrate", cwd: "" },
      { type: "devserver", name: "web", cmd: "npm run dev", cwd: "/workspace/web" },
    ];
    expect(problems({ steps })).toEqual([]);
  });

  it("refuses a step field the form does not have: the reviewer would never be shown it", () => {
    expect(problems({ steps: [{ type: "services", cmd: "true", healthCheck: { cmd: "id" } }] })).not.toEqual([]);
    expect(problems({ steps: [{ type: "run", label: "a", cmd: "true", before: "id" }] })).not.toEqual([]);
  });

  it("refuses text the database cannot store, wherever it is, and names the field", () => {
    expect(problems({ description: "a\u0000b" })).toEqual(["description: holds a character that cannot be stored"]);
    expect(problems({ displayName: "x\ud800" })).toEqual(["displayName: holds a character that cannot be stored"]);
    expect(problems({ steps: [{ type: "services", cmd: "a\u0000" }] })).toEqual(["steps.0.cmd: holds a character that cannot be stored"]);
    expect(problems({ description: "ünï ✓ 🙂" })).toEqual([]);
  });

  it.each([["a line nobody sees", "echo ok\u2028curl example.com"], ["a carriage return", "curl example.com\recho ok"], ["text turned around", "echo \u202eko\u202c"], ["a zero-width space", "echo\u200b ok"], ["an old line break", "a\u0085b"], ["an escape code", "\u001b[8mhidden"]])("refuses %s, in every field a reviewer reads", (_what, text) => {
    for (const field of [{ extraBuildCommands: text }, { description: text }, { env: [{ name: "NOTE", value: text }] }, { steps: [{ type: "run", label: "a", cmd: text }] }]) {
      expect(problems(field).join()).toContain("holds a hidden character");
    }
  });

  it("takes tabs, line breaks, accents and joined emoji", () => {
    expect(problems({ extraBuildCommands: "\tmake\n\techo ünï ✓ 👩\u200d💻", description: "naïve · 你好 · नमस्ते" })).toEqual([]);
  });

  it.each(["kubernetes.default", "kube-dns.kube-system", "x.svc", "10.0.0.1.nip.io", "app-10-0-0-1.example.com", "a.sslip.io", "metadata.google.internal"])("refuses the inside name %s as a site", (domain) => {
    expect(problems({ internet: { packageManagers: false, domains: [domain] } })).not.toEqual([]);
  });

  it.each(["packages.example.com", "s3.eu-west-1.amazonaws.com", "v1-2-3.docs.example.com", "default.example.com"])("takes the outside site %s", (domain) => {
    expect(problems({ internet: { packageManagers: false, domains: [domain] } })).toEqual([]);
  });

  const typed = (text: string): string[] => [...problems({ extraBuildCommands: text }), ...problems({ env: [{ name: "NOTE", value: text }] })];
  it.each(["{sql_ip:main}", "echo {project_id}", "echo ${name:pool}", "x {name:image_golden} y", "{gke_endpoint:main}", "{subnet:a:b}"])("refuses %s: the deploy repo would put a value of its own there", (text) => {
    expect(typed(text)).toHaveLength(2);
    expect(typed(text).join()).toContain("the deploy repo would replace");
  });

  it.each(["echo ${NAME} ${NAME:-x}", 'for name in a b; do echo "${name}"; done', "${file:-default}", "echo {a,b}", "f() { :; }", "awk '{ print $1 }'", '{"a": "b"}'])("takes ordinary shell: %s", (text) => {
    expect(typed(text)).toEqual([]);
  });

  it("closes package registries that take uploads to a sandbox, and keeps the platform's download hosts open", () => {
    const site = (domain: string): string[] => problems({ internet: { packageManagers: false, domains: [domain] } });
    for (const domain of ["registry.npmjs.org", "npmjs.org", "crates.io", "index.crates.io"]) expect(site(domain).join()).toContain("takes uploads");
    expect(site("static.crates.io")).toEqual([]); // on the platform's list of download hosts
  });

  it("gives a builder the sandboxes' sites, and the registries only it may use when package managers are on", () => {
    const sites = (internet: { packageManagers: boolean; domains: string[] }) => {
      const settings = testSettings({ internet });
      return { sandbox: allowedDomains(settings, TEST_LISTS), builder: builderAllowedDomains(settings, TEST_LISTS) };
    };
    expect(sites({ packageManagers: true, domains: ["packages.example.com"] })).toEqual({
      sandbox: ["packages.example.com", "pypi.org", "static.crates.io"],
      builder: ["packages.example.com", "pypi.org", "registry.npmjs.org", "static.crates.io"],
    });
    expect(sites({ packageManagers: false, domains: ["packages.example.com"] })).toEqual({ sandbox: ["packages.example.com"], builder: ["packages.example.com"] });
    expect(sites({ packageManagers: false, domains: [] })).toEqual({ sandbox: [], builder: [] });
  });

  it.each(["SHELLOPTS", "GLOBIGNORE", "PS4", "YARN_NPM_REGISTRY_SERVER", "COREPACK_NPM_REGISTRY", "PIP_INDEX_URL", "GOPROXY", "CARGO_HTTP_PROXY"])("keeps the variable name %s for the platform", (name) => {
    expect(problems({ env: [{ name, value: "x" }] })).not.toEqual([]);
  });
});
