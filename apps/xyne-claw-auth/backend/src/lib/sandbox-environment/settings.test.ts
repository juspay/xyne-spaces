import { describe, expect, it } from "vitest";
import { ENVIRONMENT_FIELDS, environmentFieldProblems } from "xyne-claw-shared/sandbox-env/environment-approval";
import { diskPlan, gatewayHostProblem, offDiskFindings, offDiskProblems, offDiskWhy, parseEnvironmentSettings, resolveRepos, settingsShape } from "./settings.js";
import { TEST_CLUSTER, TEST_LISTS, TEST_VISIBILITY, testSettings } from "./test-fixtures.js";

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

  it("takes a repository on any git host the gateway serves: no builder key is asked for, and a host it does not serve is refused", () => {
    expect(problems({})).toEqual([]);
    const asked = (gatewayGitHosts: string[]): string[] => {
      const result = parseEnvironmentSettings(testSettings(), TEST_LISTS, { ...TEST_CLUSTER, gatewayGitHosts });
      return result.ok ? [] : result.problems;
    };
    expect(asked(["github.com"])).toEqual(["repos.0.url: the git gateway doesn't serve git.example.net, so no sandbox could clone it"]);
    // a name every object has is no git host
    expect(gatewayHostProblem("constructor", TEST_CLUSTER.gatewayGitHosts)).not.toBeNull();
  });

  it("puts only public GitHub repositories on the disk; a Bitbucket one, a private one and one GitHub said nothing of stay off it", () => {
    const repos = resolveRepos(testSettings({
      repos: [
        { url: "ssh://git@ssh.git.example.net/acme/web.git", branch: "main", access: "rw" },
        { url: "https://github.com/acme-org/shared-lib.git", branch: "main", folder: "shared", access: "r" },
        { url: "https://github.com/acme-org/closed.git", branch: "main", access: "r" },
        { url: "https://github.com/acme-org/unasked.git", branch: "main", access: "r" },
      ],
    }));
    const plan = diskPlan(repos, new Map([...TEST_VISIBILITY, ["github.com/acme-org/closed", "private"]]));
    expect(plan.onDisk.map((repo) => repo.folder)).toEqual(["shared"]);
    expect(plan.offDisk.map((repo) => [repo.folder, repo.reason])).toEqual([["web", "not-github"], ["closed", "private"], ["unasked", "unknown"]]);
    // a Bitbucket server is never asked about, whatever an answer says
    expect(diskPlan(repos, new Map([["git.example.net/acme/web", "public"]])).offDisk[0]).toMatchObject({ folder: "web", reason: "not-github" });
  });

  it("says why a repository is not on the disk: the git host it is on, by name, or what GitHub's 404 can mean", () => {
    expect(offDiskWhy({ reason: "not-github", host: "git.example.net" })).toBe("it is on git.example.net, not on GitHub");
    expect(offDiskWhy({ reason: "not-github", host: "bitbucket.example.org" })).toBe("it is on bitbucket.example.org, not on GitHub");
    // GitHub says 404 for a private repository and for one that is not there (a typo) alike
    expect(offDiskWhy({ reason: "private", host: "github.com" })).toBe(
      "GitHub does not show it to somebody who is not signed in: it is private, or there is no repository of that name",
    );
    expect(offDiskWhy({ reason: "unknown", host: "github.com" })).toBe("GitHub did not say whether it is public; try again in a few minutes");
  });

  it("refuses an install step for a repository off the disk, and extra build commands when the main one is off it; nothing else", () => {
    expect(offDiskProblems(testSettings(), TEST_VISIBILITY)).toEqual([]);
    expect(offDiskProblems(testSettings({ steps: [{ type: "install", packages: [] }] }), TEST_VISIBILITY)).toEqual([]);
    expect(offDiskProblems(testSettings({ extraBuildCommands: "  \n" }), TEST_VISIBILITY)).toEqual([]);
    expect(offDiskProblems(testSettings({ steps: [{ type: "run", label: "x", cmd: "npm ci" }, { type: "install", packages: ["."] }] }), TEST_VISIBILITY)).toEqual([
      "steps.1: installs packages in web, which is not on the disk (it is on git.example.net, not on GitHub). Packages are installed only for a repository on the disk; remove this step",
    ]);
    expect(offDiskProblems(testSettings({ steps: [{ type: "install", packages: ["../shared/pkg"] }] }), TEST_VISIBILITY)).toEqual([]);
    expect(offDiskProblems(testSettings({ steps: [{ type: "install", packages: ["../shared/pkg"] }] }), new Map())).toEqual([
      "steps.0: installs packages in shared, which is not on the disk (GitHub did not say whether it is public; try again in a few minutes). Packages are installed only for a repository on the disk; remove this step",
    ]);
  });

  it("checks every package folder of an install step with its own command too, and the main repository's folder", () => {
    // the main repository is public on GitHub, and the other one is on a Bitbucket server
    const mainPublic = (steps: ReturnType<typeof testSettings>["steps"]) =>
      testSettings({
        repos: [
          { url: "https://github.com/acme-org/shared-lib.git", branch: "main", folder: "shared", access: "r" },
          { url: "ssh://git@ssh.git.example.net/acme/web.git", branch: "main", access: "rw" },
        ],
        steps,
      });
    const refusal = "steps.0: installs packages in web, which is not on the disk (it is on git.example.net, not on GitHub). Packages are installed only for a repository on the disk; remove this step";
    expect(offDiskProblems(mainPublic([{ type: "install", packages: ["../web"], cmd: "npm ci --ignore-scripts" }]), TEST_VISIBILITY)).toEqual([refusal]);
    expect(offDiskProblems(mainPublic([{ type: "install", packages: [".", "../web/app"], cmd: "pnpm install" }]), TEST_VISIBILITY)).toEqual([refusal]);
    expect(offDiskProblems(mainPublic([{ type: "install", packages: ["."], cmd: "pnpm install" }, { type: "install", packages: ["packages/ui"] }]), TEST_VISIBILITY)).toEqual([]);
    // the main repository off the disk still refuses a step with its own command, whatever its packages
    expect(offDiskProblems(testSettings({ steps: [{ type: "install", packages: ["../shared"], cmd: "pnpm install" }] }), TEST_VISIBILITY)).toEqual([
      "steps.0: installs packages in web, which is not on the disk (it is on git.example.net, not on GitHub). Packages are installed only for a repository on the disk; remove this step",
    ]);
  });

  it("works out a package's folder under /workspace, as the sandbox's cd does: a way round through /workspace still names the repository, a path out of it names none", () => {
    // the main repository is public on GitHub; the one in lib is on a Bitbucket server, so off the disk
    const withLib = (packages: string[]) =>
      testSettings({
        repos: [
          { url: "https://github.com/acme-org/shared-lib.git", branch: "main", folder: "shared", access: "r" },
          { url: "ssh://git@ssh.git.example.net/acme/web.git", branch: "main", folder: "lib", access: "rw" },
        ],
        steps: [{ type: "install", packages }],
      });
    // cd /workspace/shared/../../workspace/lib is /workspace/lib
    expect(offDiskProblems(withLib(["../../workspace/lib"]), TEST_VISIBILITY)).toEqual([
      "steps.0: installs packages in lib, which is not on the disk (it is on git.example.net, not on GitHub). Packages are installed only for a repository on the disk; remove this step",
    ]);
    // out of /workspace: no repository is there
    for (const outside of ["../../etc", "../..", "../../../lib"]) expect(offDiskProblems(withLib([outside]), TEST_VISIBILITY), outside).toEqual([]);
    expect(offDiskProblems(withLib(["../../workspace/shared/app"]), TEST_VISIBILITY)).toEqual([]);
  });

  it("tells a refusal that only GitHub's missing answer makes from one that stays whatever GitHub says", () => {
    const steps = [{ type: "install" as const, packages: ["../shared"] }];
    // the shared library is on GitHub, which said nothing
    expect(offDiskFindings(testSettings({ steps }), new Map())).toEqual([{ problem: expect.stringContaining("steps.0: installs packages in shared"), waitsFor: ["github.com/acme-org/shared-lib"] }]);
    // the main repository is on a Bitbucket server: no answer from GitHub changes that
    expect(offDiskFindings(testSettings({ steps: [{ type: "install", packages: [".", "../shared"] }] }), new Map())).toEqual([{ problem: expect.stringContaining("installs packages in web"), waitsFor: [] }]);
    expect(offDiskFindings(testSettings({ extraBuildCommands: "make" }), new Map())).toEqual([{ problem: expect.stringContaining("extraBuildCommands"), waitsFor: [] }]);
  });

  it("takes each repository read only or read and write, as the request says, and refuses one that says neither, naming it", () => {
    const [web, shared] = testSettings().repos as [ReturnType<typeof testSettings>["repos"][number], ReturnType<typeof testSettings>["repos"][number]];
    for (const access of ["r", "rw"]) expect(problems({ repos: [web, { ...shared, access }] }), access).toEqual([]);
    const { access: _gone, ...without } = shared;
    expect(problems({ repos: [web, without] })).toEqual(['repos.1.access: must be "r" (read only) or "rw" (read and write)']);
    for (const access of ["w", "RW", "", null, ["r"], true]) expect(problems({ repos: [web, { ...shared, access }] }), String(access)).toEqual(['repos.1.access: must be "r" (read only) or "rw" (read and write)']);
  });

  it("takes a read and write repository's branches to push, which replace claw/*, and none or an empty list for claw/*", () => {
    const [web, shared] = testSettings().repos as [ReturnType<typeof testSettings>["repos"][number], ReturnType<typeof testSettings>["repos"][number]];
    expect(problems({ repos: [{ ...web, push: ["claw/*", "dev", "fix/*"] }, shared] })).toEqual([]);
    expect(problems({ repos: [{ ...web, push: [] }, shared] })).toEqual([]);
    expect(problems({ repos: [{ ...web, push: Array.from({ length: 32 }, (_, i) => `team/${i}`) }, shared] })).toEqual([]);
    const result = parseEnvironmentSettings({ ...testSettings(), repos: [{ ...web, push: ["dev"] }, shared] }, TEST_LISTS, TEST_CLUSTER);
    expect(result.ok && result.settings.repos[0]).toEqual({ ...web, push: ["dev"] });
  });

  it.each([
    ["every branch", "*"],
    ["main", "main"],
    ["master", "master"],
    ["main in another case", "MAIN"],
    ["a release* branch", "release*"],
    ["Release-2", "Release-2"],
    ["a tag", "refs/tags/v1"],
    ["a full ref", "refs/heads/dev"],
  ])("refuses %s in a repository's branches to push, naming the repository and the branch", (_what, pattern) => {
    const [web, shared] = testSettings().repos as [ReturnType<typeof testSettings>["repos"][number], ReturnType<typeof testSettings>["repos"][number]];
    expect(problems({ repos: [{ ...web, push: ["dev", pattern] }, shared] })).toEqual([expect.stringMatching(/^repos\.0\.push\.1: must be a branch name such as "dev"/)]);
  });

  it("refuses 33 branches, one twice, the repository's own branch, and a list on a read only repository", () => {
    const [web, shared] = testSettings().repos as [ReturnType<typeof testSettings>["repos"][number], ReturnType<typeof testSettings>["repos"][number]];
    expect(problems({ repos: [{ ...web, push: Array.from({ length: 33 }, (_, i) => `team/${i}`) }, shared] })).toEqual(["repos.0.push: at most 32 branches"]);
    expect(problems({ repos: [{ ...web, push: ["dev", "dev"] }, shared] })).toEqual(["repos.0.push.1: is in the list twice"]);
    expect(problems({ repos: [{ ...web, branch: "develop", push: ["develop"] }, shared] })).toEqual(["repos.0.push.0: covers the repository's own branch, which takes work by pull request only"]);
    expect(problems({ repos: [web, { ...shared, push: ["dev"] }] })).toEqual([expect.stringMatching(/^repos\.1\.push: a read-only repository is never pushed to/)]);
    expect(problems({ repos: [{ ...web, push: "dev" }, shared] })).toEqual([expect.stringMatching(/^repos\.0\.push/)]);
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
