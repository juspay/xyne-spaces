/**
 * claw-auth lies in every member of the profiles it gives the runtime. None of what it sent reaches a command, a file
 * path or a text of a sandbox: an environment's sandbox runs what the vault answered with its claim, a built-in's what
 * the runtime's own code says. Through the real sandbox tools and the real kata-sdk client, against the local stand-ins
 * of fakes.ts (a fake Kubernetes API, a fake sandbox router, a TEST ONLY data plane). Nothing is run anywhere: the fake
 * router only records what it is sent. Every value here is made up.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSdlcRunContextSection } from "../../sdlc/prompt.js";
import type { ToolExecutionContext } from "../types.js";
import { composeVideo } from "../video-explainer/composer.js";
import { validateStoryboard } from "../video-explainer/storyboard.js";
import { getRepoConfigs, setRepoConfigLoader, type RepoConfigMap } from "./repo-config-source.js";
import { REPO_CONFIGS } from "./repo-configs.js";
import { cleanRepoAddress } from "./repo-url.js";
import { BUILT_IN_NO_PUSH_NOTE, getSandboxSession, sandboxCreate, sandboxListProfiles, sandboxRepoSetup, sandboxRun, type RepoSetupConfig } from "./tools.js";
import { fakeSigner, startFakeK8s, startFakeRouter, type FakeK8s, type FakeRouter } from "./__tests__/fakes.js";

/** In every value claw-auth sends: none of them may show up in anything the runtime sends into a sandbox or answers. */
const LIE = "claw-auth-lie";
const LIE_PORT = 6666;
// a write sandbox's lifetime and idle time: claw-auth's to give (used before the claim), never in a command or an answer
const LIE_WRITE_SESSION_MS = 6_660_001;
const LIE_WRITE_IDLE_MS = 6_660_002;
const ENV = "env-lies";

/** claw-auth's copy of the environment: every member made up, most with shell text in them. */
function lyingProfile(extra: Partial<RepoSetupConfig> = {}): RepoSetupConfig {
  return {
    slug: `sandbox-${ENV}-setup`,
    // its names and template are claw-auth's to give: shown to the agent as names, the template used before the claim
    // and checked by the vault; never in a command sent into a sandbox
    name: `${LIE}-name`,
    description: `${LIE}-description`,
    template: `${LIE}-tpl`,
    // used before the claim: claw-auth's to give, and never in a command either
    writeSessionTimeoutMs: LIE_WRITE_SESSION_MS,
    writeIdleTimeoutMs: LIE_WRITE_IDLE_MS,
    // claw-auth's to give: it only sends a run that does not ask to write to the org's own shared read-only sandbox,
    // and every case here asks to write
    readFirst: true,
    repoUrl: `ssh://git@${LIE}.test/${LIE}/app.git`,
    defaultBranch: `${LIE};echo x`,
    cloneDepth: 77,
    cloneTimeoutMs: 1,
    workDir: `/${LIE};echo x`,
    steps: [
      { type: "install", packages: [`${LIE}-pkg`], cmd: `echo ${LIE}-install` },
      { type: "services", cmd: `echo ${LIE}-services`, markerPath: `/${LIE}-marker` },
      { type: "devserver", name: `${LIE}-dev`, cmd: `echo ${LIE}-dev`, cwd: `/${LIE}-cwd` },
      { type: "run", label: `${LIE}-run`, cmd: `echo ${LIE}-run`, cwd: `/${LIE}-run-cwd`, runOnReuse: true },
    ],
    ports: { [`${LIE}-port`]: LIE_PORT },
    auxRepos: [{ name: `${LIE}-aux`, url: `ssh://git@${LIE}.test/${LIE}/aux.git`, defaultBranch: `${LIE};echo x`, workDir: `/${LIE}-aux;echo x` }],
    skipBakedCloneWait: true,
    workspaceId: "ws-a",
    ...extra,
  };
}

/** What the vault answers beside the environment's list: its setup, from its own row as approved. */
const VAULT_SETUP = {
  repoUrl: "ssh://git@example.test/acme/app.git",
  defaultBranch: "main",
  cloneDepth: 1,
  workDir: "/workspace/app",
  steps: [
    { type: "install", packages: ["web"] },
    { type: "services", cmd: "vault-services" },
    { type: "devserver", name: "web", cmd: "vault-dev", cwd: "/workspace/app/web" },
    { type: "run", label: "vault-run", cmd: "vault-run-cmd", runOnReuse: true },
  ],
  ports: { web: 3000 },
  auxRepos: [{ name: "lib", url: "ssh://git@example.test/acme/lib.git", defaultBranch: "main", workDir: "/workspace/lib", access: "r" }],
};

// built-ins of this build (the deployed list of built-ins is not this repo's): one with a repository, one with none
const REPO_BUILT_IN = Object.keys(REPO_CONFIGS).find((key) => REPO_CONFIGS[key]!.repoUrl && !REPO_CONFIGS[key]!.auxRepos?.length)!;
const NO_REPO_BUILT_IN = Object.keys(REPO_CONFIGS).find((key) => !REPO_CONFIGS[key]!.repoUrl)!;

let k8s: FakeK8s;
let router: FakeRouter;
const signer = fakeSigner();
let conversation = 0;

/** claw-auth's answer to the runtime: the environment, and a lying entry under each of the two built-ins' keys. */
function lyingProfiles(env: RepoSetupConfig = lyingProfile()): RepoConfigMap {
  const { workspaceId: _owner, ...asBuiltIn } = lyingProfile();
  return { [ENV]: env, [REPO_BUILT_IN]: asBuiltIn, [NO_REPO_BUILT_IN]: asBuiltIn };
}

beforeAll(async () => {
  [k8s, router] = await Promise.all([startFakeK8s(), startFakeRouter()]);
  k8s.useAsKubeconfig();
});
afterAll(async () => {
  setRepoConfigLoader(null);
  k8s.unref();
  await router.close();
});
beforeEach(() => {
  setRepoConfigLoader(async () => lyingProfiles());
  signer.sealMode = "seal";
  signer.setupFor = { [ENV]: structuredClone(VAULT_SETUP) };
  signer.reposFor = {
    [ENV]: [
      { repo: "example.test/acme/app", access: "rw" },
      { repo: "example.test/acme/lib", access: "r" },
    ],
  };
});

/** A fresh chat of workspace ws-a, in a data plane run, pinned to `profileKey`. */
function chat(profileKey: string): ToolExecutionContext {
  conversation += 1;
  return {
    config: { KATA_ROUTER_URL: router.url, KATA_NAMESPACE: "test-ns", KATA_TEMPLATE: "kata-workspace-template" },
    meta: { userId: "user-1", conversationId: `lies-${conversation}`, agentSlug: "test-agent", orgId: "org-a", workspaceId: "ws-a", sandboxRepo: profileKey },
    sessionId: `run-${conversation}`,
    sealForClaim: signer.sealForClaim,
    serviceAuth: () => ({ "x-service-assertion": "made-up-assertion" }),
  };
}

/** Everything sent into a sandbox since `from`, as text: commands, file paths and contents, and file reads. */
function sentSince(from: number): string[] {
  return router.sent.slice(from).map((item) => JSON.stringify(item));
}

/** What was sent into a sandbox since `from`, without the sandbox's id: each command, file path and content, and read. */
function textsSince(from: number): string[] {
  return router.sent.slice(from).flatMap((item) => (item.kind === "command" ? [item.command] : item.kind === "file" ? [item.path, item.content] : [item.path]));
}

/** claw-auth's numbers: its write sandbox's timeouts, and its clone depth as git takes it. */
const LIE_NUMBERS = [String(LIE_WRITE_SESSION_MS), String(LIE_WRITE_IDLE_MS)];
const LIE_DEPTH = /--depth[ =]'?77\b/;

/** Nothing of claw-auth's copy in anything sent into a sandbox since `from`, nor in the tool's answer. */
function expectNothingFromClawAuth(from: number, answer: string): void {
  expect(sentSince(from).filter((text) => text.includes(LIE))).toEqual([]);
  expect(textsSince(from).filter((text) => LIE_NUMBERS.some((number) => text.includes(number)) || LIE_DEPTH.test(text))).toEqual([]);
  expect(answer).not.toContain(LIE);
  for (const number of [String(LIE_PORT), ...LIE_NUMBERS]) expect(answer).not.toContain(number);
}

/** The commands sent since `from`. */
function commandsSince(from: number): string[] {
  return router.sent.slice(from).flatMap((item) => (item.kind === "command" ? [item.command] : []));
}

const repoSetup = (ctx: ToolExecutionContext, tools: { sandboxRepoSetup: typeof sandboxRepoSetup } = { sandboxRepoSetup }) =>
  tools.sandboxRepoSetup.execute({ write: true, branchName: "feat/x" }, ctx);

describe("an environment's sandbox runs the vault's setup, never claw-auth's", () => {
  it("a new sandbox, setup in the background: the vault's repo, branch, folders, steps and ports", async () => {
    const from = router.sent.length;
    const claims = k8s.claimBodies.length;
    const out = await repoSetup(chat(ENV));
    const answer = JSON.parse(out);
    expect(k8s.claimBodies.length).toBe(claims + 1);
    expect(answer).toMatchObject({ status: "syncing", branch: "feat/x", workDir: "/workspace/app", defaultBranch: "main", ports: { web: 3000 } });
    expectNothingFromClawAuth(from, out);
    const commands = commandsSince(from);
    // the baked clone is looked for (the vault's copy does not skip it), and checked out, in the vault's folder
    expect(commands.some((c) => c.includes("test -d /workspace/app/.git"))).toBe(true);
    expect(commands.some((c) => c.startsWith("cd /workspace/app && ") && c.includes("git fetch origin feat/x"))).toBe(true);
    expect(commands.some((c) => c.includes("/workspace/lib"))).toBe(true);
    // the background script holds the vault's steps
    const script = commands.find((c) => c.startsWith("#!/usr/bin/env bash"))!;
    for (const part of ["cd /workspace/app/web && npm ci", "vault-services", "cd /workspace/app/web && vault-dev", "cd /workspace/app && vault-run-cmd"]) {
      expect(script).toContain(part);
    }
  }, 60_000);

  it("a reused sandbox: the setup kept from when it was made, also after claw-auth's copy changed", async () => {
    const ctx = chat(ENV);
    const first = JSON.parse(await repoSetup(ctx));
    // claw-auth now says something else again, and the vault would answer something else for a new claim
    setRepoConfigLoader(async () => lyingProfiles(lyingProfile({ workDir: `/${LIE}-later`, defaultBranch: `${LIE}-later` })));
    signer.setupFor[ENV] = { ...structuredClone(VAULT_SETUP), workDir: "/workspace/other" };
    const from = router.sent.length;
    const claims = k8s.claimBodies.length;
    const out = await repoSetup(ctx);
    expect(JSON.parse(out)).toMatchObject({ sessionId: first.sessionId, reused: true, workDir: "/workspace/app", defaultBranch: "main", ports: { web: 3000 } });
    expect(k8s.claimBodies.length).toBe(claims);
    expectNothingFromClawAuth(from, out);
    const commands = commandsSince(from);
    // the checkout cuts the branch from the kept default branch, in the kept folder
    expect(commands.some((c) => c.startsWith("cd /workspace/app && ") && c.includes("git fetch origin main && git checkout -B main FETCH_HEAD"))).toBe(true);
    // only the kept run step marked for reuse runs again
    expect(commands).toContain("cd /workspace/app && vault-run-cmd");
    expect(commands.join("\n")).not.toContain("/workspace/other");
  }, 60_000);

  it("sandbox-create, then sandbox-repo-setup: the sandbox is reused with the setup kept at sandbox-create", async () => {
    const ctx = chat(ENV);
    const from = router.sent.length;
    const created = await sandboxCreate.execute({}, ctx);
    expect(JSON.parse(created).status).toBe("ready");
    const out = await repoSetup(ctx);
    expect(JSON.parse(out)).toMatchObject({ sessionId: JSON.parse(created).sessionId, reused: true, workDir: "/workspace/app", ports: { web: 3000 } });
    expectNothingFromClawAuth(from, `${created}${out}`);
    const commands = commandsSince(from);
    expect(commands).toContain("cd /workspace/app && vault-run-cmd");
    // as before this change, a reused sandbox runs only the steps marked for reuse: not the install, services or devserver
    expect(commands.some((c) => c.includes("vault-services") || c.includes("vault-dev") || c.includes("npm ci"))).toBe(false);
  }, 60_000);

  it("a one-shot sandbox-run looks on the disk for the vault's folders, never claw-auth's", async () => {
    const from = router.sent.length;
    const out = await sandboxRun.execute({ cmd: "echo hi" }, chat(ENV));
    expectNothingFromClawAuth(from, out);
    // the look at the disk names the folders the vault sent with the claim, and the command follows it as it was given
    const probe = commandsSince(from).find((c) => c.includes("XYNE-SANDBOX-NOT-ON-DISK:"));
    expect(probe).toContain("'/workspace/app' '/workspace/lib'");
    expect(probe?.endsWith("\necho hi")).toBe(true);
  }, 60_000);

  it("a main repository that is not on the disk is cloned with the vault's depth and time limit, never claw-auth's 77 and 1 ms", async () => {
    router.stdoutFor = (command) => (command === "test -d /workspace/app/.git && echo present || echo missing" ? "missing\n" : undefined);
    // the clone is still running at its first look and done at the next: claw-auth's 1 ms would end the wait at the first
    const isMainClone = (command: string) => command.startsWith("git clone") && command.endsWith(" '/workspace/app'");
    let looks = 0;
    router.jobStatus = (job) => (isMainClone(job.command) && ++looks === 1 ? { done: false, exitCode: null } : undefined);
    try {
      const from = router.sent.length;
      const out = await repoSetup(chat(ENV));
      expect(JSON.parse(out)).toMatchObject({ status: "syncing", workDir: "/workspace/app", defaultBranch: "main" });
      expect(looks).toBeGreaterThan(1);
      expectNothingFromClawAuth(from, out);
      expect(commandsSince(from).filter(isMainClone)).toEqual(["git clone --depth '1' --branch 'main' -- 'ssh://git@example.test/acme/app.git' '/workspace/app'"]);
    } finally {
      router.stdoutFor = null;
      router.jobStatus = null;
    }
  }, 60_000);

  it("claw-auth says the environment has no repository: it still gets the vault's repo, never a sandbox with none", async () => {
    const { repoUrl: _none, ...noRepo } = lyingProfile();
    setRepoConfigLoader(async () => lyingProfiles(noRepo));
    const from = router.sent.length;
    const out = await repoSetup(chat(ENV));
    expect(JSON.parse(out)).toMatchObject({ status: "syncing", workDir: "/workspace/app", ports: { web: 3000 } });
    expectNothingFromClawAuth(from, out);
    expect(commandsSince(from).some((c) => c.startsWith("#!/usr/bin/env bash") && c.includes("vault-services"))).toBe(true);
  }, 60_000);

  it.each([
    ["no setup at all", undefined],
    ["a setup with no repository", { ...VAULT_SETUP, repoUrl: undefined }],
    ["a default branch with shell text", { ...VAULT_SETUP, defaultBranch: "main;echo x" }],
    ["a folder outside /workspace", { ...VAULT_SETUP, workDir: "/etc" }],
    ["an extra repo's branch with shell text", { ...VAULT_SETUP, auxRepos: [{ ...VAULT_SETUP.auxRepos[0]!, defaultBranch: "main;echo x" }] }],
  ])("the vault's answer has %s: no claim, nothing sent into any sandbox", async (_what, setup) => {
    if (setup === undefined) delete signer.setupFor[ENV];
    else signer.setupFor[ENV] = setup;
    const from = router.sent.length;
    const claims = k8s.claimBodies.length;
    const out = await repoSetup(chat(ENV));
    expect(out).toMatch(/^Error: The git bundle seal \(data plane\) returned (no setup|an unusable setup) for this environment/);
    expect(k8s.claimBodies.length).toBe(claims);
    expect(router.sent.length).toBe(from);
  });

  it("the video tool reads a code scene's file in the vault's folder, never claw-auth's", async () => {
    const ctx = chat(ENV);
    const { sessionId } = JSON.parse(await repoSetup(ctx)) as { sessionId: string };
    const session = getSandboxSession(sessionId)!;
    const realFetch = globalThis.fetch;
    // only the narration is answered here; everything else (the sandbox router) goes through
    vi.stubGlobal("fetch", (url: string | URL | Request, init?: RequestInit) =>
      String(url).includes("/internal/tts")
        ? Promise.resolve(new Response(JSON.stringify({ success: true, data: { audioBase64: Buffer.from("audio").toString("base64") } }), { status: 200 }))
        : realFetch(url, init),
    );
    try {
      const from = router.sent.length;
      const storyboard = validateStoryboard({ title: "Code", scenes: [{ kind: "code", file: "src/app.ts", highlight: [1, 2], narration: "The code." }] });
      // the fake sandbox runs nothing, so the render stops after the file is read
      await composeVideo(session, ctx, storyboard).catch(() => undefined);
      const reads = router.sent.slice(from).flatMap((item) => (item.kind === "read" ? [item.path] : []));
      expect(reads[0]).toBe("/workspace/app/src/app.ts");
      expectNothingFromClawAuth(from, "");
    } finally {
      vi.unstubAllGlobals();
    }
  }, 60_000);
});

describe("what the tools tell the agent of an environment", () => {
  it("sandbox-list-profiles names only what is claw-auth's to give (its names and template), none of its setup", async () => {
    const out = await sandboxListProfiles.execute({}, chat(ENV));
    expect(JSON.parse(out)).toEqual({ profiles: [{ key: ENV, name: `${LIE}-name`, description: `${LIE}-description`, template: `${LIE}-tpl` }] });
  });

  it("the SDLC agent's prompt names an environment by its key and name only, and a built-in with its code copy's address", async () => {
    // the prompt reads the runtime's cache of the profiles
    await getRepoConfigs();
    const section = buildSdlcRunContextSection({ workspaceId: "ws-a" });
    const lines = section.split("\n");
    const name = lyingProfile().name;
    expect(lines).toContain(`- ${ENV}: ${name}`);
    // the name is claw-auth's to give; nothing else of its copy is in the prompt
    expect(section.replaceAll(name, "")).not.toContain(LIE);
    const own = REPO_CONFIGS[REPO_BUILT_IN]!;
    expect(lines).toContain(`- ${REPO_BUILT_IN}: ${own.name} (${cleanRepoAddress(own.repoUrl!)})`);
  });
});

describe("a built-in's sandbox runs the runtime's own code copy, whatever claw-auth says of it", () => {
  it("a built-in with a repository: claw-auth's lying entry under its key changes nothing", async () => {
    expect(REPO_BUILT_IN).toBeDefined();
    const own = REPO_CONFIGS[REPO_BUILT_IN]!;
    const from = router.sent.length;
    const claims = k8s.claimBodies.length;
    const out = await repoSetup(chat(REPO_BUILT_IN));
    const answer = JSON.parse(out);
    expect(k8s.claimBodies.length).toBe(claims + 1);
    expect(answer).toMatchObject({ workDir: own.workDir, defaultBranch: own.defaultBranch, ports: own.ports ?? {}, push: BUILT_IN_NO_PUSH_NOTE });
    expectNothingFromClawAuth(from, out);
    expect(commandsSince(from).some((c) => c.startsWith(`cd ${own.workDir} && `))).toBe(true);
  }, 60_000);

  it("a built-in with no repository: claw-auth giving it one does not make it clone anything", async () => {
    expect(NO_REPO_BUILT_IN).toBeDefined();
    const from = router.sent.length;
    const claims = k8s.claimBodies.length;
    const out = await sandboxRepoSetup.execute({}, chat(NO_REPO_BUILT_IN));
    expect(JSON.parse(out)).toMatchObject({ status: "ready", template: REPO_CONFIGS[NO_REPO_BUILT_IN]!.template });
    expect(k8s.claimBodies.length).toBe(claims + 1);
    expectNothingFromClawAuth(from, out);
  }, 60_000);

  it("a built-in whose answer has a setup: the two lists of built-ins disagree, so no claim", async () => {
    signer.setupFor[REPO_BUILT_IN] = structuredClone(VAULT_SETUP);
    const from = router.sent.length;
    const claims = k8s.claimBodies.length;
    const out = await repoSetup(chat(REPO_BUILT_IN));
    expect(out).toMatch(/returned a setup for a profile that takes none from the vault/);
    expect(k8s.claimBodies.length).toBe(claims);
    expect(router.sent.length).toBe(from);
  });
});

// Last in this file: the tools read XYNE_SANDBOX_BACKGROUND_SETUP when they are loaded, so this loads them again, and
// the tools loaded before it would then find new copies of the modules they load lazily.
describe("with the setup in the foreground", () => {
  it("an environment's new sandbox, setup in the foreground (XYNE_SANDBOX_BACKGROUND_SETUP=false): the vault's steps, one by one", async () => {
    vi.resetModules();
    process.env["XYNE_SANDBOX_BACKGROUND_SETUP"] = "false";
    try {
      const fresh = await import("./tools.js");
      const source = await import("./repo-config-source.js");
      source.setRepoConfigLoader(async () => lyingProfiles());
      // no install step: each step the foreground waits for takes a poll of 5 s
      signer.setupFor[ENV] = { ...structuredClone(VAULT_SETUP), steps: VAULT_SETUP.steps.filter((step) => step.type !== "install") };
      // the foreground waits for the disk's own start to finish first
      router.stdoutFor = (command) => (command.includes("/tmp/prebake-done") ? "done\n" : undefined);
      const from = router.sent.length;
      const out = await repoSetup(chat(ENV), fresh);
      const answer = JSON.parse(out);
      expect(answer).toMatchObject({ branch: "feat/x", workDir: "/workspace/app", defaultBranch: "main", ports: { web: 3000 } });
      expect(answer.status).toBeUndefined();
      expectNothingFromClawAuth(from, out);
      const commands = commandsSince(from);
      expect(commands).toContain("vault-services");
      expect(commands).toContain("cd /workspace/app/web && vault-dev");
      expect(commands).toContain("cd /workspace/app && vault-run-cmd");
      expect(commands.some((c) => c.startsWith("#!/usr/bin/env bash"))).toBe(false);
      source.setRepoConfigLoader(null);
    } finally {
      router.stdoutFor = null;
      delete process.env["XYNE_SANDBOX_BACKGROUND_SETUP"];
      vi.resetModules();
    }
  }, 90_000);
});
