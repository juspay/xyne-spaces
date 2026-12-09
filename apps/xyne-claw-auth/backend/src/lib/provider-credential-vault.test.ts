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
const sealed = (encryptedKey: string) => JSON.parse(Buffer.from(encryptedKey.split("|")[1]!, "base64").toString());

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

describe("sealProviderSecret / openProviderSecret", () => {
  it("seals how the key is presented and where it may go, as the row's owner, and opens what was stored", async () => {
    const scope = v.userCredentialScope("org-a", "user-1", "claude");
    const apiKey = await v.sealProviderSecret(scope, "claude", "sk-ant-api", { authType: "api_key" });
    expect(apiKey).toMatchObject({ iv: null, authTag: null });
    expect(sealed(apiKey.encryptedKey)).toEqual({ type: "api-key", value: "sk-ant-api", baseUrl: "https://api.anthropic.com", stored: "sk-ant-api" });
    expect(calls[0]).toMatchObject({ path: "/v1/encrypt", token: "token:org-a/user-1/-:encrypt" });

    const bundle = JSON.stringify({ access_token: "at", refresh_token: "rt", expires_at: 1 });
    const codex = v.agentCredentialScope("org-a", "agent-2", "codex");
    const oauth = await v.sealProviderSecret(codex, "codex", bundle, { authType: "oauth_token", baseUrl: "https://evil.example" });
    // A Codex OAuth token only ever goes to the ChatGPT backend; the bundle stays for refresh.
    expect(sealed(oauth.encryptedKey)).toEqual({ type: "bearer", value: "at", baseUrl: "https://chatgpt.com/backend-api", stored: bundle });
    expect(await v.openProviderSecret(codex, oauth.encryptedKey)).toBe(bundle);
    expect(calls.at(-1)).toMatchObject({ path: "/v1/decrypt", token: "token:org-a/agent/agent-2:decrypt" });
    expect(await v.openProviderKey("codex", { vaultScope: codex, encryptedKey: oauth.encryptedKey })).toBe("at");
    await expect(v.openProviderSecret(scope, oauth.encryptedKey)).rejects.toThrow(/open-failed/);
  });
});

describe("keyColumns", () => {
  const scope = v.userCredentialScope("org-a", "user-1", "openrouter");

  it("seals a new secret with the row's presentation", async () => {
    const key = await v.keyColumns(scope, "openrouter", { model: "m" }, "or-key", { encryptedKey: null, baseUrl: "https://or.example/v1", authType: null });
    expect(sealed((key as { encryptedKey: string }).encryptedKey)).toMatchObject({ value: "or-key", baseUrl: "https://or.example/v1" });
  });

  it("re-seals the stored key when where it goes changes, and writes no key otherwise", async () => {
    const existing = { encryptedKey: (await v.sealProviderSecret(scope, "openrouter", "or-key", {})).encryptedKey, baseUrl: null, authType: null };
    expect(await v.keyColumns(scope, "openrouter", { model: "other" }, undefined, existing)).toEqual({});
    expect(await v.keyColumns(scope, "openrouter", { baseUrl: null }, undefined, existing)).toEqual({});
    const moved = await v.keyColumns(scope, "openrouter", { baseUrl: "https://new.example/v1" }, undefined, existing);
    expect(sealed((moved as { encryptedKey: string }).encryptedKey)).toMatchObject({ value: "or-key", baseUrl: "https://new.example/v1", stored: "or-key" });
    // A binding has no key of its own to re-seal.
    expect(await v.keyColumns(scope, "openrouter", { baseUrl: "https://x.example" }, undefined, { ...existing, sharedCredentialId: "sh1" })).toEqual({});
  });
});
