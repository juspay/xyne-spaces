import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../config.js", () => ({ CONFIG: { clawEncryptionUrl: "http://vault", litellmBaseUrl: "http://litellm:4000" } }));
vi.mock("./encryption-scope-token.js", () => ({
  ENCRYPTION_SCOPE_TOKEN_HEADER: "x-claw-scope-token",
  mintEncryptionScopeToken: (s: { orgId: string; userId: string; agentId?: string; ops: string[] }) => `token:${s.orgId}/${s.userId}/${s.agentId ?? "-"}:${s.ops.join(",")}`,
}));
vi.mock("./service-assertion.js", () => ({ serviceAuthHeaders: () => ({ "x-service-assertion": "a" }) }));

type Call = { path: string; token: string; item: Record<string, unknown> };
let calls: Call[] = [];

/** A vault whose "ciphertext" is the plaintext's base64 with the path it was sealed for. */
vi.mock("./safe-fetch.js", () => ({
  internalFetch: vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
    const path = new URL(url).pathname;
    const item = (JSON.parse(init.body) as { items: Array<Record<string, unknown>> }).items[0]!;
    calls.push({ path, token: init.headers["x-claw-scope-token"]!, item });
    const scope = item["scope"] as { path: string };
    const out =
      path === "/v1/encrypt"
        ? { ciphertext: `${scope.path}|${item["data"] as string}` }
        : (item["ciphertext"] as string).startsWith(`${scope.path}|`)
          ? { data: (item["ciphertext"] as string).split("|")[1] }
          : { error: "open-failed" };
    return new Response(JSON.stringify({ items: [out] }), { status: 200 });
  }),
}));

const v = await import("./provider-credential-vault.js");

beforeEach(() => {
  calls = [];
});

describe("credential scopes and handles", () => {
  it("name the row the vault reads, and hash to the data plane's handle", () => {
    expect(v.userCredentialScope("org-a", "user-1", "claude")).toEqual({ org: "org-a", user: "user-1", path: "creds/user/claude" });
    expect(v.agentCredentialScope("org-a", "agent-2", "codex")).toEqual({ org: "org-a", user: "agent", agent: "agent-2", path: "creds/agent/codex" });
    expect(v.sharedCredentialScope({ id: "sh1", orgId: "org-a", ownerUserId: "user-1" })).toEqual({ org: "org-a", user: "user-1", path: "creds/shared/sh1" });
    // Same values as the data plane's auth.rs test (credential_handle).
    expect(v.credentialHandle(v.userCredentialScope("org-a", "user-1", "claude"))).toBe("cred-df100c9ca58a8910");
    expect(v.credentialHandle(v.agentCredentialScope("org-a", "agent-2", "codex"))).toBe("cred-31c9b447dceac81b");
    expect(v.credentialClaim(v.agentCredentialScope("org-a", "agent-2", "codex"))).toEqual({ org: "org-a", sub: "agent", agt: "agent-2", path: "creds/agent/codex" });
  });
});

describe("sealCredentialText", () => {
  it("seals as the row's owner with an encrypt-only token: claw-auth never decrypts a stored credential", async () => {
    const scope = v.agentCredentialScope("org-a", "agent-2", "codex");
    const ct = await v.sealCredentialText(scope, "{\"token\":\"t\"}");
    expect(ct).toBe(`creds/agent/codex|${Buffer.from("{\"token\":\"t\"}").toString("base64")}`);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ path: "/v1/encrypt", token: "token:org-a/agent/agent-2:encrypt" });
    expect(Object.keys(v)).not.toContain("openProviderSecret");
  });
});
