import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../config.js", () => ({
  CONFIG: {
    encryptionKey: Buffer.alloc(32),
  },
}));
vi.mock("../db.js", () => ({ prisma: {} }));
const redis = vi.hoisted(() => ({ set: vi.fn(async () => "OK") }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => redis } }));
vi.mock("./users-jit.js", () => ({ resolveCanonicalUserIdOrSelf: async (id: string) => id }));
// The token endpoints are stubbed hosts; the stub stands in for the network, so skip
// safeFetch's DNS check and let it reach the stubbed global fetch.
vi.mock("./safe-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./safe-fetch.js")>()),
  safeFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));
vi.mock("../crypto.js", () => ({ encrypt: () => ({ ciphertext: "c", iv: "i", authTag: "a" }) }));

process.env["G_ID"] = "gid";
process.env["G_SECRET"] = "gsec";

const { createClassicOAuthProvider } = await import("./classic-oauth-provider.js");

const server = { name: "G", url: "", description: "d" };
const first = createClassicOAuthProvider({
  type: "g", label: "G", clientIdEnv: "G_ID", clientSecretEnv: "G_SECRET",
  authUrl: "https://a/authorize", tokenUrl: "https://a/token", scope: "s", server,
});
const second = createClassicOAuthProvider({
  type: "m", label: "M", clientIdEnv: "G_ID", clientSecretEnv: "G_SECRET",
  authUrl: "https://b/authorize", tokenUrl: "https://b/token", scope: "s", server,
});

afterEach(() => vi.unstubAllGlobals());

describe("createClassicOAuthProvider — exports", () => {
  it("exposes router/callbackRouter/provider keyed by type", () => {
    expect(typeof first.router).toBe("function");
    expect(typeof first.callbackRouter).toBe("function");
    expect(first.provider.serverType).toBe("g");
    expect(second.provider.serverType).toBe("m");
  });

  it("builds the consent URL with the env client id and a state kept server-side", async () => {
    const url = new URL(await first.provider.authorize!("u1"));
    expect(url.origin + url.pathname).toBe("https://a/authorize");
    expect(url.searchParams.get("client_id")).toBe("gid");
    expect(url.searchParams.get("response_type")).toBe("code");
    const state = url.searchParams.get("state")!;
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(redis.set).toHaveBeenCalledWith(`claw:oauth:state:${state}`, expect.stringContaining('"userId":"u1"'), "EX", 600);
  });
});
