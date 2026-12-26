import { publicError } from "./http.js";
import { describe, it, expect, vi, beforeEach } from "vitest";

// The data plane makes the request with the stored key (credentials/call); claw-auth only reads the reply.
const dataPlane = vi.hoisted(() => ({ calls: [] as Array<{ kind: string; purpose: string }>, reply: { ok: true, status: 200, body: {} } as { ok: boolean; status: number; body?: unknown } | Error }));
vi.mock("./data-plane.js", () => ({
  DataPlaneError: class DataPlaneError extends Error {
    constructor(readonly status: number, message: string, readonly reason?: string) {
      super(message);
    }
  },
  callCredential: vi.fn(async (_actor: unknown, _cred: unknown, kind: string, purpose: string) => {
    dataPlane.calls.push({ kind, purpose });
    if (dataPlane.reply instanceof Error) throw dataPlane.reply;
    return dataPlane.reply;
  }),
}));

// Which LLM endpoints the org approved (lib/llm-endpoints.ts); every one, unless a test says not.
const endpointApproved = vi.hoisted(() => ({ value: true }));
vi.mock("./llm-endpoints.js", () => ({
  effectiveLlmEndpoint: (_provider: string, baseUrl?: string | null) => baseUrl || "https://grid.example.com",
  endpointOrigin: (url: string) => new URL(url).origin,
  isLlmEndpointApproved: vi.fn(async () => endpointApproved.value),
}));

const { listStoredModels, modelServedBy, modelsFrom, providerNeedsKey, verifyStoredCredential } = await import("./provider-credential-verify.js");

const base = {
  actor: { orgId: "org-a", userId: "user-1" },
  credential: { org: "org-a", user: "user-1", path: "creds/user/claude" },
  provider: "claude",
  baseUrl: null,
  authType: "api_key",
};

beforeEach(() => {
  dataPlane.calls = [];
  dataPlane.reply = { ok: true, status: 200, body: {} };
  endpointApproved.value = true;
});

describe("verifyStoredCredential", () => {
  it("asks the data plane for the kind's model list and reads the models", async () => {
    dataPlane.reply = { ok: true, status: 200, body: { data: [{ id: "claude-opus-4-8", display_name: "Opus" }] } };
    expect(await verifyStoredCredential(base)).toEqual({ ok: true, models: [{ id: "claude-opus-4-8", name: "Opus" }] });
    expect(dataPlane.calls).toEqual([{ kind: "claude", purpose: "models" }]);
    await verifyStoredCredential({ ...base, provider: "codex", authType: "oauth_token" });
    expect(dataPlane.calls.at(-1)).toEqual({ kind: "codex-oauth", purpose: "models" });
  });

  it("never asks for a key on an endpoint its org has not approved", async () => {
    endpointApproved.value = false;
    const v = await verifyStoredCredential({ ...base, baseUrl: "https://llm.example.com" });
    expect(v).toMatchObject({ ok: false, kind: "rejected" });
    expect(dataPlane.calls).toHaveLength(0);
  });

  it("reports a 4xx as a rejected key and a 5xx as unreachable", async () => {
    dataPlane.reply = { ok: false, status: 401 };
    expect(await verifyStoredCredential(base)).toMatchObject({ ok: false, kind: "rejected", status: 401 });
    dataPlane.reply = { ok: false, status: 503 };
    expect(await verifyStoredCredential(base)).toMatchObject({ ok: false, kind: "unreachable" });
  });

  it("reports the data plane refusing (no such kind or purpose) as rejected", async () => {
    const { DataPlaneError } = await import("./data-plane.js");
    dataPlane.reply = new DataPlaneError(403, "refused", "kind-unknown");
    expect(await verifyStoredCredential(base)).toMatchObject({ ok: false, kind: "rejected" });
  });

  it("has nothing to verify for the keyless platform provider", async () => {
    expect(await verifyStoredCredential({ ...base, provider: "spaces" })).toEqual({ ok: true, models: [] });
    expect(providerNeedsKey("spaces")).toBe(false);
    expect(dataPlane.calls).toHaveLength(0);
  });
});

describe("modelsFrom", () => {
  it("reads each provider's own model-list shape", () => {
    expect(modelsFrom("codex", "oauth_token", { models: [{ slug: "gpt-5.5", display_name: "GPT-5.5" }, { slug: "hidden", visibility: "hide" }] })).toEqual([{ id: "gpt-5.5", name: "GPT-5.5" }]);
    expect(modelsFrom("codex", "api_key", { data: [{ id: "gpt-5.5" }, { id: "whisper-1" }] })).toEqual([{ id: "gpt-5.5", name: "gpt-5.5" }]);
    expect(modelsFrom("copilot", null, { data: [{ id: "c1", name: "C1", capabilities: { type: "chat" } }, { id: "e1", capabilities: { type: "embeddings" } }] })).toEqual([{ id: "c1", name: "C1" }]);
    expect(modelsFrom("litellm", null, { data: [{ id: "private-large" }] })).toEqual([{ id: "private-large", name: "private-large" }]);
    expect(modelsFrom("claude", null, "not json")).toEqual([]);
  });
});

describe("modelServedBy", () => {
  const models = [{ id: "claude-opus-4-8", name: "Opus" }];

  it("accepts a model the key serves", () => {
    expect(modelServedBy(models, "claude-opus-4-8")).toBe(true);
  });

  it("rejects a model the key does not serve", () => {
    expect(modelServedBy(models, "gpt-5.5")).toBe(false);
  });

  it("stays out of the way when no model is pinned or none could be listed", () => {
    expect(modelServedBy(models, null)).toBe(true);
    expect(modelServedBy([], "anything")).toBe(true);
  });
});

describe("listStoredModels", () => {
  it("throws the provider's refusal as text a route may answer with", async () => {
    dataPlane.reply = { ok: false, status: 401 };
    const row = { vaultScope: base.credential, baseUrl: null, authType: null };
    const err = await listStoredModels(base.actor, "claude", row).catch((e: unknown) => e);
    expect(publicError(err)).toBe("Anthropic rejected this key (401).");
  });
});
