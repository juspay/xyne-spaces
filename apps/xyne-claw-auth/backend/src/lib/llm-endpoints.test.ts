import { beforeEach, describe, expect, it, vi } from "vitest";

const { CONFIG, prisma } = vi.hoisted(() => ({
  CONFIG: {
    litellmBaseUrl: "https://litellm.internal.example",
    customLlmEndpoints: "admin-approval" as "off" | "admin-approval",
    allowedLlmProviders: [] as string[],
  },
  prisma: {
    organization: { findUnique: vi.fn(), update: vi.fn() },
    userProviderCredentials: { findMany: vi.fn() },
    agentProviderCredentials: { findMany: vi.fn() },
    sharedProviderCredential: { findMany: vi.fn() },
  },
}));

vi.mock("../config.js", () => ({ CONFIG }));
vi.mock("../db.js", () => ({ prisma }));
vi.mock("./audit.js", () => ({ writeAuditLog: vi.fn(async () => {}) }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
// The org's endpoints as the data plane lists them (plane/endpoints.rs).
const { deviceCall } = vi.hoisted(() => ({ deviceCall: vi.fn() }));
vi.mock("./data-plane.js", () => ({ deviceCall }));

const CUSTOM = "https://llm.custom.example/v1";
let org = 0;

async function load() {
  vi.resetModules();
  return import("./llm-endpoints.js");
}

function orgWith(customLlmEndpoints: boolean, approved: string[]) {
  prisma.organization.findUnique.mockResolvedValue({ customLlmEndpoints });
  deviceCall.mockResolvedValue({ endpoints: approved.map((origin) => ({ origin, approvedBy: "admin", approvedAt: 1 })) });
}

beforeEach(() => {
  vi.clearAllMocks();
  CONFIG.customLlmEndpoints = "admin-approval";
  CONFIG.allowedLlmProviders = [];
  org += 1;
});

describe("the deployment ceiling", () => {
  it("off: an approved custom endpoint is not used, and nothing new can be requested", async () => {
    CONFIG.customLlmEndpoints = "off";
    orgWith(true, ["https://llm.custom.example"]);
    const m = await load();
    expect(await m.isLlmEndpointApproved(`org${org}`, CUSTOM)).toBe(false);
    expect(await m.llmEndpointStatus(`org${org}`, "claude", CUSTOM, null)).toBe("disabled");
  });

  it("off: the providers' own endpoints still work", async () => {
    CONFIG.customLlmEndpoints = "off";
    const m = await load();
    expect(await m.isLlmEndpointApproved(`org${org}`, "https://api.anthropic.com")).toBe(true);
  });

  it("admin-approval: an org that turned custom endpoints on uses its approved ones", async () => {
    orgWith(true, ["https://llm.custom.example"]);
    const m = await load();
    expect(await m.isLlmEndpointApproved(`org${org}`, CUSTOM)).toBe(true);
  });
});

describe("the org switch", () => {
  it("an org with custom endpoints off ignores origins the data plane approved", async () => {
    orgWith(false, ["https://llm.custom.example"]);
    const m = await load();
    expect(await m.isLlmEndpointApproved(`org${org}`, CUSTOM)).toBe(false);
    expect(await m.llmEndpointStatus(`org${org}`, "claude", CUSTOM, null)).toBe("disabled");
    expect(await m.pendingLlmEndpoints(`org${org}`)).toEqual([]);
  });

  it("turning the org on does not lift the deployment's off", async () => {
    CONFIG.customLlmEndpoints = "off";
    prisma.organization.update.mockResolvedValue({});
    const m = await load();
    const policy = await m.setOrgCustomLlmEndpoints(`org${org}`, true, "admin");
    expect(policy).toEqual({ org: true, deployment: "off", effective: false });
  });
});

describe("the provider allow-list", () => {
  it("only LiteLLM: the providers' own endpoints are no longer built in", async () => {
    CONFIG.customLlmEndpoints = "off";
    CONFIG.allowedLlmProviders = ["litellm"];
    const m = await load();
    expect(await m.isLlmEndpointApproved(`org${org}`, "https://api.anthropic.com")).toBe(false);
    expect(await m.isLlmEndpointApproved(`org${org}`, "https://litellm.internal.example/v1")).toBe(true);
    expect(m.isLlmProviderAllowed("claude")).toBe(false);
    expect(m.isLlmProviderAllowed("LiteLLM")).toBe(true);
  });
});

describe("what a member's form is told", () => {
  it("names the deployment when it is off there", async () => {
    CONFIG.customLlmEndpoints = "off";
    const m = await load();
    expect(await m.memberLlmEndpointPolicy(`org${org}`)).toEqual({ customEndpoints: false, offBy: "deployment", providers: [] });
  });

  it("names the org when only the org turned it off", async () => {
    orgWith(false, []);
    const m = await load();
    expect((await m.memberLlmEndpointPolicy(`org${org}`)).offBy).toBe("org");
  });

  it("allows custom endpoints when both allow them", async () => {
    orgWith(true, []);
    const m = await load();
    expect(await m.memberLlmEndpointPolicy(`org${org}`)).toEqual({ customEndpoints: true, offBy: null, providers: [] });
  });
});

describe("the data plane keeps the approvals", () => {
  it("a saved custom endpoint is pending until the data plane lists it", async () => {
    orgWith(true, []);
    let m = await load();
    expect(await m.llmEndpointStatus(`org${org}`, "claude", CUSTOM, null)).toBe("pending");
    orgWith(true, ["https://llm.custom.example"]);
    m = await load();
    expect(await m.llmEndpointStatus(`org${org}`, "claude", CUSTOM, null)).toBe("approved");
  });

  it("an admin is asked for each custom origin the org's saved credentials use, once, until approved", async () => {
    orgWith(true, ["https://approved.example"]);
    prisma.userProviderCredentials.findMany.mockResolvedValue([{ provider: "claude", baseUrl: CUSTOM, authType: null }]);
    prisma.agentProviderCredentials.findMany.mockResolvedValue([
      { provider: "claude", baseUrl: "https://llm.custom.example/v2", authType: null },
      { provider: "claude", baseUrl: "https://approved.example/v1", authType: null },
    ]);
    prisma.sharedProviderCredential.findMany.mockResolvedValue([{ provider: "claude", baseUrl: "https://llm.custom.example:8443/v1", authType: null }]);
    const m = await load();
    expect(await m.pendingLlmEndpoints(`org${org}`)).toEqual(["https://llm.custom.example"]);
    expect(prisma.userProviderCredentials.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { baseUrl: { not: null }, user: { orgId: `org${org}` } } }));
    expect(prisma.sharedProviderCredential.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { baseUrl: { not: null }, orgId: `org${org}` } }));
  });
});

describe("asking the data plane", () => {
  it("asks for this org's list, and only when the org has custom endpoints on", async () => {
    orgWith(false, ["https://llm.custom.example"]);
    let m = await load();
    await m.isLlmEndpointApproved(`org${org}`, CUSTOM);
    expect(deviceCall).not.toHaveBeenCalled();
    orgWith(true, ["https://llm.custom.example"]);
    m = await load();
    expect(await m.isLlmEndpointApproved(`org${org}`, CUSTOM)).toBe(true);
    expect(deviceCall).toHaveBeenCalledWith("llm-endpoints", { orgId: `org${org}`, userId: "claw-auth" }, {});
  });

  it("with the data plane down, custom endpoints are not used but the providers' own still are", async () => {
    orgWith(true, []);
    deviceCall.mockRejectedValue(new Error("down"));
    const m = await load();
    expect(await m.isLlmEndpointApproved(`org${org}`, CUSTOM)).toBe(false);
    expect(await m.isLlmEndpointApproved(`org${org}`, "https://api.anthropic.com")).toBe(true);
  });

  it("an origin the data plane can't approve (http, a port) is rejected when saved", async () => {
    orgWith(true, []);
    const m = await load();
    expect(await m.llmEndpointStatus(`org${org}`, "claude", "http://llm.custom.example/v1", null)).toBe("rejected");
    expect(await m.llmEndpointStatus(`org${org}`, "claude", "https://llm.custom.example:8443/v1", null)).toBe("rejected");
  });
});
