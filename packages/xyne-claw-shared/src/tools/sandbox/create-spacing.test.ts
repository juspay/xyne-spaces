/** When the sandbox tools wait between two sandboxes, and what they say when too many wait. */
import { beforeEach, expect, it, vi } from "vitest";
import type { KataClientOptions } from "@xyne/kata-sdk";
import type { ToolExecutionContext } from "../types.js";
import { setRepoConfigLoader } from "./repo-config-source.js";
import { sandboxCreate, sandboxRepoSetup, sandboxRun } from "./tools.js";

const made = vi.hoisted(() => [] as KataClientOptions[]);
const failure = vi.hoisted(() => ({ message: "" }));
vi.mock("@xyne/kata-sdk", async (importActual) => ({
  ...(await importActual<typeof import("@xyne/kata-sdk")>()),
  KataClient: class {
    constructor(options: KataClientOptions) {
      made.push(options);
    }
    findSessions = async () => [];
    createSession = async () => {
      throw new Error(failure.message);
    };
    withSession = () => this.createSession();
  },
}));

const context = (template: string, meta = {}): ToolExecutionContext => ({
  signSandboxCall: () => ({}),
  config: { KATA_ROUTER_URL: "http://router.test", KATA_NAMESPACE: "ns", KATA_TEMPLATE: template },
  meta: { userId: "u", conversationId: "c", agentSlug: "a", ...meta },
  sessionId: "run",
  signGitScope: async () => ({ token: "t", repos: [] }),
}) as unknown as ToolExecutionContext;

beforeEach(() => void (made.length = 0));

it("a template without code is made without a wait; another is spaced", async () => {
  for (const [template, spacing] of [["kata-workspace-template", 0], ["agent-workspace-gvisor-template", undefined]] as const) {
    made.length = 0;
    await sandboxCreate.execute({}, context(template));
    await sandboxRun.execute({ command: "true" }, context(template));
    expect(made.length).toBeGreaterThan(0);
    for (const options of made) expect(options).toMatchObject({ template });
    expect(new Set(made.map((options) => options.minCreateSpacingMs))).toEqual(new Set([spacing]));
  }
});

it.each([
  ["Too many sandboxes are starting right now. Try again in a few minutes.", true],
  ["Timed out waiting for SandboxClaim kata-claim-1 to bind to a sandbox.", true],
  ["Timed out waiting for sandbox box to reach Running phase.", true],
  ["Making SandboxClaim kata-claim-1 took too long.", true],
  ["Making SandboxClaim kata-claim-1 failed: ECONNREFUSED", true],
  ["No git scope was returned for SandboxClaim kata-claim-1; the claim was not created.", false],
])("a sandbox of a profile, with or without a repository, that doesn't start is unavailable for now: %s", async (message, unavailable) => {
  failure.message = message;
  const profile = { slug: "sandbox-proj-setup", name: "p", description: "p", repoUrl: "https://git.example.test/a/b.git", defaultBranch: "main", workDir: "/workspace/b", template: "proj-template", steps: [] };
  const { repoUrl: _none, ...without } = profile;
  setRepoConfigLoader(async () => ({ proj: profile, tools: without }));
  for (const sandboxRepo of ["proj", "tools"]) {
    const out = await sandboxRepoSetup.execute({ write: true, branchName: "feat/x" }, context("proj-template", { sandboxRepo }));
    expect(out.includes("sandbox_unavailable")).toBe(unavailable);
    expect(out).toContain(message);
  }
});
