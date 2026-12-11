import { beforeEach, describe, expect, it, vi } from "vitest";

const { CONFIG, prisma } = vi.hoisted(() => ({
  CONFIG: {
    litellmBaseUrl: "https://litellm.internal.example",
    customLlmEndpoints: "admin-approval" as "off" | "admin-approval",
    allowedLlmProviders: [] as string[],
  },
  prisma: {
    organization: { findUnique: vi.fn(), update: vi.fn() },
    llmEndpoint: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), create: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("../config.js", () => ({ CONFIG }));
vi.mock("../db.js", () => ({ prisma }));
vi.mock("./audit.js", () => ({ writeAuditLog: vi.fn(async () => {}) }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

const CUSTOM = "https://llm.custom.example/v1";
let org = 0;

async function load() {
  vi.resetModules();
  return import("./llm-endpoints.js");
}

function orgWith(customLlmEndpoints: boolean, approved: string[]) {
  prisma.organization.findUnique.mockResolvedValue({ customLlmEndpoints });
  prisma.llmEndpoint.findMany.mockResolvedValue(approved.map((origin) => ({ origin })));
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
    expect(await m.requestLlmEndpoint(`org${org}`, "claude", CUSTOM, null, "u1", true)).toBe("disabled");
    expect(prisma.llmEndpoint.upsert).not.toHaveBeenCalled();
    expect(prisma.llmEndpoint.create).not.toHaveBeenCalled();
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
  it("an org with custom endpoints off ignores rows it approved and files nothing", async () => {
    orgWith(false, ["https://llm.custom.example"]);
    const m = await load();
    expect(await m.isLlmEndpointApproved(`org${org}`, CUSTOM)).toBe(false);
    expect(await m.requestLlmEndpoint(`org${org}`, "claude", CUSTOM, null, "u1", true)).toBe("disabled");
  });

  it("an admin cannot approve a request while custom endpoints are off", async () => {
    orgWith(false, []);
    prisma.llmEndpoint.findUnique.mockResolvedValue({ id: "e1", orgId: `org${org}`, origin: "https://llm.custom.example" });
    const m = await load();
    await expect(m.reviewLlmEndpoint(`org${org}`, "e1", true, "admin")).rejects.toBeInstanceOf(m.LlmCustomEndpointsOffError);
    expect(prisma.llmEndpoint.update).not.toHaveBeenCalled();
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
