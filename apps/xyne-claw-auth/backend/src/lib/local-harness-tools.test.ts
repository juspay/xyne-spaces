import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalHarnessRun } from "@prisma/client";

vi.mock("./service-assertion.js", () => ({
  serviceAuthHeaders: (aud: string, method: string) => ({ "x-service-assertion": `test:${aud}:${method}` }),
}));
vi.mock("./internal-service-auth.js", () => ({ postRunCallback: vi.fn() }));
// The run's tool listing is claw-auth's own function, called as the run (lib/run-callbacks.ts).
const own = vi.hoisted(() => ({ sessionMcpTools: vi.fn() }));
vi.mock("./run-callbacks.js", () => own);
vi.mock("./run-control.js", () => ({ runFor: vi.fn() }));
vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://auth.local",
    xyneClawUrl: "http://claw.local",
    localHarnessRunTimeoutMs: 600000,
    localHarnessEnabled: true,
  },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

vi.mock("../db.js", () => ({ prisma: { user: { findUnique: vi.fn(async () => null) } } }));

vi.mock("../redis.js", () => ({
  redisService: { getConnection: () => ({ get: vi.fn(async () => null), set: vi.fn(async () => "OK"), del: vi.fn(async () => 1) }) },
}));

vi.mock("./session-tokens.js", () => ({ mintSessionToken: vi.fn(() => "token") }));

vi.mock("../repositories/localHarnessRepository.js", () => ({
  authenticatedProviders: vi.fn(() => ["codex-cli"]),
  localHarnessRepository: {
    setPendingAction: vi.fn(async () => true),
    enqueueRun: vi.fn(async () => ({ id: "run-2" })),
  },
}));

vi.mock("../repositories/index.js", () => ({
  agentRepository: { findBySlug: vi.fn(async () => ({ config: { tools: { custom: [] } } })) },
}));

function makeRun(localSandbox: Record<string, unknown> | undefined): LocalHarnessRun {
  return {
    id: "run-1",
    sessionId: "sess-1",
    userId: "user-1",
    orgId: "org-1",
    agentSlug: "assistant",
    provider: "codex-cli",
    model: null,
    pendingActionId: null,
    envelope: localSandbox ? { localSandbox } : {},
  } as unknown as LocalHarnessRun;
}

const CONTAINER_TOOLS = [
  "container-run",
  "container-run-detached",
  "container-poll-job",
  "container-write-file",
  "container-read-file",
  "container-edit-file",
];

describe("listToolsForRun container tools", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no request: the listing is a function call"); }));
    own.sessionMcpTools.mockReset();
    own.sessionMcpTools.mockResolvedValue({ status: 200, body: { success: true, data: [] } });
  });

  it("lists through claw-auth's own tool listing, as the run, with no request", async () => {
    const { listToolsForRun } = await import("./local-harness.js");
    const run = makeRun(undefined);
    await listToolsForRun(run);
    expect(own.sessionMcpTools).toHaveBeenCalledWith(run);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("lists the container tools for a container run", async () => {
    const { listToolsForRun } = await import("./local-harness.js");
    const specs = await listToolsForRun(makeRun({ command: "chat", instruction: "", skills: [], container: true }));
    const names = specs.map((s) => s.toolName);
    for (const slug of CONTAINER_TOOLS) expect(names).toContain(slug);
    expect(names).toContain("deliver-files");
    expect(names).not.toContain("page-open-file");
  });

  it("omits the container tools for a plain local sandbox run", async () => {
    const { listToolsForRun } = await import("./local-harness.js");
    const specs = await listToolsForRun(makeRun({ command: "chat", instruction: "", skills: [] }));
    const names = specs.map((s) => s.toolName);
    for (const slug of CONTAINER_TOOLS) expect(names).not.toContain(slug);
    expect(names).toContain("deliver-files");
  });

  it("omits both sandbox and container tools when no localSandbox is set", async () => {
    const { listToolsForRun } = await import("./local-harness.js");
    const specs = await listToolsForRun(makeRun(undefined));
    const names = specs.map((s) => s.toolName);
    for (const slug of CONTAINER_TOOLS) expect(names).not.toContain(slug);
    expect(names).not.toContain("deliver-files");
  });
});
