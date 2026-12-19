import { beforeAll, describe, expect, it, vi } from "vitest";

// The device's key lives in IndexedDB in a browser; here it is one in-memory slot.
const held = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("./util", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./util")>()),
  keySlot: () => ({
    get: async () => held.value,
    put: async (value: unknown) => {
      held.value = value;
    },
    clear: async () => {
      held.value = undefined;
    },
  }),
}));

const { cardRunSignature, cardValuesHash, credentialSignature, messageRunSignature, runSignature, runSignatureHeaders, sandboxSignature, sha256Hex } = await import("./device");

let publicKey: CryptoKey;
beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  publicKey = pair.publicKey;
  held.value = { id: "dev1", privateKey: pair.privateKey, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
});

/** The signed payload, after checking the signature over it with the device's public key. */
async function opened(signature: string): Promise<Record<string, unknown>> {
  const [id, body, sig] = signature.split(".");
  expect(id).toBe("dev1");
  const bytes = Buffer.from(body!, "base64url");
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, Buffer.from(sig!, "base64url"), bytes);
  expect(ok).toBe(true);
  return JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
}

// The data plane checks claim `task` == lowercase hex SHA-256 of RunStart.task's UTF-8 bytes.
describe("runSignature", () => {
  it("names the conversation and the SHA-256 of the exact task text", async () => {
    const task = "  Summarise the thread, then ask @Ana ✓ \n";
    const payload = await opened(await runSignature("chat-1", "helper", task));
    expect(payload).toMatchObject({ op: "run", conversation: "chat-1", agent: "helper", task: await sha256Hex(task), v: 1 });
    expect(payload["task"]).toMatch(/^[0-9a-f]{64}$/);
    expect(payload).not.toHaveProperty("transitKey");
  });

  it("does not trim or normalise the task", async () => {
    const a = await opened(await runSignature("chat-1", "helper", "hello"));
    const b = await opened(await runSignature("chat-1", "helper", "hello "));
    expect(a["task"]).not.toBe(b["task"]);
  });

  it("carries the transit key when there is one", async () => {
    const payload = await opened(await runSignature("chat-1", "helper", "hi", "key.abc"));
    expect(payload).toMatchObject({ transitKey: "key.abc", task: await sha256Hex("hi") });
  });

  it("puts the signature in x-claw-device-signature", async () => {
    const headers = await runSignatureHeaders("chat-2", "helper", "do it");
    expect(Object.keys(headers)).toEqual(["x-claw-device-signature"]);
    expect(await opened(headers["x-claw-device-signature"]!)).toMatchObject({ conversation: "chat-2", task: await sha256Hex("do it") });
  });

  it("matches a known digest for a known task", async () => {
    expect(await sha256Hex("hello")).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  });
});

// The data plane takes a sandbox request, or a typed git token, only under its own op (plane/devices.rs check_sandbox).
describe("sandboxSignature", () => {
  it.each(["sandbox-ask", "sandbox-org-token"] as const)("%s is the op, with the path and the hash", async (op) => {
    const payload = await opened(await sandboxSignature({ op, path: `${op}/acme-web/req-1`, hash: "ab".repeat(32) }));
    expect(payload).toEqual({ op, path: `${op}/acme-web/req-1`, hash: "ab".repeat(32), v: 1, exp: expect.any(Number), nonce: expect.any(String) });
  });

  it("a model account's signature can't be made into one, whatever claw-auth names to sign", async () => {
    const named = { op: "sandbox-ask", path: "sandbox-ask/acme-web/req-1", kind: "sandbox-ask", hash: "ab".repeat(32) };
    const payload = await opened(await credentialSignature({ ...named, flow: "ab".repeat(32) }));
    expect(payload).toMatchObject({ op: "credential" });
    expect(payload).not.toHaveProperty("hash");
  });
});

describe("messageRunSignature", () => {
  it("names the agent when given one (the approve-and-run button)", async () => {
    const payload = await opened(await messageRunSignature("conv", "msg", "app-1"));
    expect(payload).toMatchObject({ message: "msg", agent: "app-1" });
  });

  it("names the conversation and the message, never a task", async () => {
    const payload = await opened(await messageRunSignature("09a87298-conv", "6f1d-msg"));
    expect(payload).toMatchObject({ op: "run", conversation: "09a87298-conv", message: "6f1d-msg", v: 1 });
    expect(payload).not.toHaveProperty("agent");
    expect(payload).not.toHaveProperty("task");
    expect(payload).not.toHaveProperty("transitKey");
  });
});

describe("cardRunSignature", () => {
  it("names the conversation, the card's message, the action and the hash of the values", async () => {
    const values = { answers: { q1: "Yes" }, notes: {} };
    const payload = await opened(await cardRunSignature("conv-1", "msg-7", { action: "submit-answers", values }));
    expect(payload).toMatchObject({
      op: "run",
      conversation: "conv-1",
      message: "msg-7",
      card: { action: "submit-answers", values: await cardValuesHash(values) },
      v: 1,
    });
    expect(payload).not.toHaveProperty("task");
    expect(payload).not.toHaveProperty("transitKey");
  });

  it("hashes the values independent of key order", async () => {
    const a = await opened(await cardRunSignature("c", "m", { action: "x", values: { a: 1, b: [2] } }));
    const b = await opened(await cardRunSignature("c", "m", { action: "x", values: { b: [2], a: 1 } }));
    expect(a["card"]).toEqual(b["card"]);
  });
});
