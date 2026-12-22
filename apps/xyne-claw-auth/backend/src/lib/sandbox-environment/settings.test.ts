import { describe, expect, it } from "vitest";
import { ENVIRONMENT_FIELDS, environmentFieldProblems } from "xyne-claw-shared/sandbox-env/environment-approval";
import { builderHostProblem, parseEnvironmentSettings, settingsShape } from "./settings.js";
import { TEST_CLUSTER, TEST_LISTS, testSettings } from "./test-fixtures.js";

const problems = (overrides: Record<string, unknown>): string[] => {
  const result = parseEnvironmentSettings({ ...testSettings(), ...overrides }, TEST_LISTS, TEST_CLUSTER);
  return result.ok ? [] : result.problems;
};

describe("a request's settings", () => {
  it("refuses a credentials field: a sandbox environment takes no keys", () => {
    const refused = problems({ credentials: [{ name: "llm", host: "llm.example.com", header: "Authorization" }] });
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatch(/credentials/);
    expect(problems({ credentials: [] })).toEqual(refused);
  });

  it("refuses a repository on a git host with no builder key when the request is sent, and says which hosts it can be on", () => {
    const { "git.example.net": _other, ...builderGitHosts } = TEST_CLUSTER.builderGitHosts;
    const asked = (hosts: typeof TEST_CLUSTER.builderGitHosts): string[] => {
      const result = parseEnvironmentSettings(testSettings(), TEST_LISTS, { ...TEST_CLUSTER, builderGitHosts: hosts });
      return result.ok ? [] : result.problems;
    };
    expect(asked(TEST_CLUSTER.builderGitHosts)).toEqual([]);
    expect(asked(builderGitHosts)).toEqual(["repos.0.url: an environment can't be built from a repository on git.example.net yet: your organization has no builder key for it, only for github.com"]);
    expect(asked({})).toEqual([
      "repos.0.url: an environment can't be built from a repository on git.example.net yet: your organization has no builder key for it",
      "repos.1.url: an environment can't be built from a repository on github.com yet: your organization has no builder key for it",
    ]);
    // a name every object has is no git host
    expect(builderHostProblem("constructor", TEST_CLUSTER.builderGitHosts)).not.toBeNull();
  });

  it("takes each repository read only or read and write, as the request says, and refuses one that says neither, naming it", () => {
    const [web, shared] = testSettings().repos as [ReturnType<typeof testSettings>["repos"][number], ReturnType<typeof testSettings>["repos"][number]];
    for (const access of ["r", "rw"]) expect(problems({ repos: [web, { ...shared, access }] }), access).toEqual([]);
    const { access: _gone, ...without } = shared;
    expect(problems({ repos: [web, without] })).toEqual(['repos.1.access: must be "r" (read only) or "rw" (read and write)']);
    for (const access of ["w", "RW", "", null, ["r"], true]) expect(problems({ repos: [web, { ...shared, access }] }), String(access)).toEqual(['repos.1.access: must be "r" (read only) or "rw" (read and write)']);
  });

  it("refuses a branch that no sandbox's claim could use, naming the repository", () => {
    const [web] = testSettings().repos as [ReturnType<typeof testSettings>["repos"][number]];
    for (const branch of ["a..b", "a//b", "feat.", "feat/"]) {
      expect([branch, problems({ repos: [{ ...web, branch }] }).join()]).toEqual([branch, expect.stringContaining("repos.0.branch")]);
    }
    expect(problems({ repos: [{ ...web, branch: "release/1.0" }] })).toEqual([]);
  });

  it("takes a request that reaches no site, and one with the package sites", () => {
    expect(problems({ network: "none" })).toEqual([]);
    expect(problems({ network: "package-sites" })).toEqual([]);
  });

  it("takes no site, port or address from a request, in any form", () => {
    for (const extra of [{ internet: { packageManagers: true, domains: ["api.example.com"] } }, { domains: ["api.example.com"] }, { internetDomains: ["api.example.com"] }, { proxyPort: 3134 }, { egress: "bake" }]) {
      expect(problems(extra).join()).toContain("Unrecognized key");
    }
    for (const network of ["package-sites,api.example.com", "api.example.com", "3134", "bake", "Package-sites", ["none"], null]) expect(problems({ network }).join()).toContain("network: ");
  });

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

  it.each([["a line nobody sees", "echo ok\u2028curl example.com"], ["a carriage return", "curl example.com\recho ok"], ["text turned around", "echo \u202eko\u202c"], ["a zero-width space", "echo\u200b ok"], ["an old line break", "a\u0085b"], ["an escape code", "\u001b[8mhidden"], ["a soft hyphen", "cu\u00adrl"], ["a joiner", "a\u200db"], ["a filler", "echo\u3164ok"], ["a variation selector", "a\ufe0f"], ["text of tag characters", "ok\u{e0063}\u{e0075}"]])("refuses %s, in every field a reviewer reads", (_what, text) => {
    for (const field of [{ extraBuildCommands: text }, { description: text }, { env: [{ name: "NOTE", value: text }] }, { steps: [{ type: "run", label: "a", cmd: text }] }]) {
      expect(problems(field).join()).toContain("holds a hidden character");
    }
  });

  it("takes tabs, line breaks, accents and plain emoji; one made with a joiner is refused, as any joiner is", () => {
    expect(problems({ extraBuildCommands: "\tmake\n\techo ünï ✓ 💻", description: "naïve · 你好 · नमस्ते" })).toEqual([]);
    expect(problems({ description: "👩\u200d💻" }).join()).toContain("holds a hidden character");
  });

  it("has exactly the fields the approver's browser knows, so none can be approved that it would refuse or not show", () => {
    // orgTokens is claw-auth's own, beside the settings (org-tokens.ts savedRequest)
    expect([...Object.keys(settingsShape.shape), "orgTokens"].sort()).toEqual([...ENVIRONMENT_FIELDS].sort());
    for (const settings of [testSettings(), testSettings({ sessionTimeoutMs: 1, idleTimeoutMs: 2, extraBuildCommands: "x\n", ports: {}, env: [], steps: [] })]) {
      const parsed = parseEnvironmentSettings(settings, TEST_LISTS, TEST_CLUSTER);
      expect(parsed.ok && environmentFieldProblems(parsed.settings)).toEqual([]);
    }
  });

  const typed = (text: string): string[] => [...problems({ extraBuildCommands: text }), ...problems({ env: [{ name: "NOTE", value: text }] })];
  it.each(["{sql_ip:main}", "echo {project_id}", "echo ${name:pool}", "x {name:image_golden} y", "{gke_endpoint:main}", "{subnet:a:b}"])("refuses %s: the deploy repo would put a value of its own there", (text) => {
    expect(typed(text)).toHaveLength(2);
    expect(typed(text).join()).toContain("the deploy repo would replace");
  });

  it.each(["echo ${NAME} ${NAME:-x}", 'for name in a b; do echo "${name}"; done', "${file:-default}", "echo {a,b}", "f() { :; }", "awk '{ print $1 }'", '{"a": "b"}'])("takes ordinary shell: %s", (text) => {
    expect(typed(text)).toEqual([]);
  });

  it.each(["SHELLOPTS", "GLOBIGNORE", "PS4", "YARN_NPM_REGISTRY_SERVER", "COREPACK_NPM_REGISTRY", "PIP_INDEX_URL", "GOPROXY", "CARGO_HTTP_PROXY"])("keeps the variable name %s for the platform", (name) => {
    expect(problems({ env: [{ name, value: "x" }] })).not.toEqual([]);
  });
});
