import { describe, expect, it, vi, afterEach } from "vitest";

// The network is the stubbed global fetch here; the SSRF helpers hand straight to it
// (their own policy is covered in lib/safe-fetch.test.ts).
vi.mock("./safe-fetch.js", async (importOriginal) => {
  const passThrough = (url: string | URL, init?: RequestInit) => fetch(String(url), init);
  return {
    ...(await importOriginal<typeof import("./safe-fetch.js")>()),
    safeFetch: passThrough,
    internalFetch: passThrough,
    callbackFetch: passThrough,
  };
});
vi.mock("./service-assertion.js", () => ({ serviceAuthHeaders: (aud: string, method: string) => ({ "x-service-assertion": `test:${aud}:${method}` }), serviceSigningConfigured: () => true }));

vi.mock("../config.js", () => ({ CONFIG: { spacesInternalUrl: "http://spaces.test" } }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const { baseConversationId, checkConversationAccess } = await import("./conversation-access.js");

function mockFetch(body: unknown, ok = true, status = 200) {
  return vi.fn().mockResolvedValue({
    ok,
    status,
    json: async () => body,
  } as unknown as Response);
}

describe("baseConversationId", () => {
  it("returns the id unchanged when not branched", () => {
    expect(baseConversationId("conv-123")).toBe("conv-123");
  });
  it("strips the __branch__ suffix to the base conversationId", () => {
    expect(baseConversationId("conv-123__branch__msg-9")).toBe("conv-123");
  });
  it("returns undefined for empty / nullish", () => {
    expect(baseConversationId(undefined)).toBeUndefined();
    expect(baseConversationId("")).toBeUndefined();
    expect(baseConversationId("   ")).toBeUndefined();
  });
});

describe("checkConversationAccess", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is ok when the user can access the conversation", async () => {
    vi.stubGlobal("fetch", mockFetch({ exists: true, canAccess: true }));
    expect(await checkConversationAccess("conv-1", "u1")).toBe("ok");
  });

  it("is denied when the conversation exists and the user can't access it", async () => {
    vi.stubGlobal("fetch", mockFetch({ exists: true, canAccess: false }));
    expect(await checkConversationAccess("conv-victim", "u1")).toBe("denied");
  });

  it("is unknown for a conversation Spaces doesn't have, a non-200 and a failed call", async () => {
    vi.stubGlobal("fetch", mockFetch({ exists: false, canAccess: false }));
    expect(await checkConversationAccess("conv-new", "u1")).toBe("unknown");
    vi.stubGlobal("fetch", mockFetch({}, false, 500));
    expect(await checkConversationAccess("conv-1", "u1")).toBe("unknown");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("timeout")));
    expect(await checkConversationAccess("conv-1", "u1")).toBe("unknown");
  });
});
