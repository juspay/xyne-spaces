import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../config.js", () => ({
  CONFIG: {
    encryptionKey: Buffer.alloc(32),
    oauthStateSigningKey: Buffer.alloc(32),
    legacyOauthStateSigningKey: Buffer.alloc(32),
  },
}));
vi.mock("../db.js", () => ({ prisma: {} }));
// The token endpoints are stubbed hosts; the stub stands in for the network, so skip
// safeFetch's DNS check and let it reach the stubbed global fetch.
vi.mock("./safe-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./safe-fetch.js")>()),
  safeFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));
vi.mock("../crypto.js", () => ({ encrypt: () => ({ ciphertext: "c", iv: "i", authTag: "a" }) }));
vi.mock("../tool-sync.js", () => ({ recordServerTools: vi.fn() }));
vi.mock("../mcp/runner.js", () => ({ evictSession: vi.fn(async () => {}) }));

process.env["OAUTH_STATE_SECRET"] ||= "test-oauth-state-secret";
process.env["ENCRYPTION_KEY"] ||= "00".repeat(32);

const { createMcpOAuthProvider } = await import("./mcp-oauth-provider.js");

const server = { name: "T", url: "https://x/", description: "d", writeToolPolicy: {}, healthcheckSpec: {} };
const confidential = createMcpOAuthProvider({
  type: "conf", label: "Conf", registerUrl: "https://x/register", authUrl: "https://x/authorize", tokenUrl: "https://x/token",
  confidential: true, scope: "a b", server,
});
const publicClient = createMcpOAuthProvider({
  type: "pub", label: "Pub", registerUrl: "https://y/register", authUrl: "https://y/authorize", tokenUrl: "https://y/token",
  confidential: false, server,
});

afterEach(() => vi.unstubAllGlobals());

describe("createMcpOAuthProvider — exports", () => {
  it("returns a router, callbackRouter, and a provider keyed by type", () => {
    expect(typeof confidential.router).toBe("function");
    expect(typeof confidential.callbackRouter).toBe("function");
    expect(confidential.provider.serverType).toBe("conf");
    expect(publicClient.provider.serverType).toBe("pub");
  });
});
