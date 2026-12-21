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

const { cardRunSignature, cardValuesHash, delegationSignature, DELEGATION_SECONDS, messageRunSignature, runSignature, runSignatureHeaders, runStartSignature, sealedRunSignature, sealedRunSignatureHeaders, sha256Hex } =
  await import("./device");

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

  it("names the hash of what was attached that scopes Spaces calls, as the data plane computes it", async () => {
    const attached = [
      { type: "canvas", id: "cv-1" },
      { type: "channel", id: " ch-1 ", threadId: "th-1" },
      { type: "channel", id: "ch-1" },
      { type: "ticket", id: "tk-1", threadId: " " },
    ];
    const payload = await opened(await runSignature("chat-1", "helper", "hi", undefined, attached));
    // plane/attached.rs `claim`: one `type\tid\tthreadId` line each, trimmed, each kind and id once.
    expect(payload["attached"]).toBe(await sha256Hex("channel\tch-1\tth-1\nticket\ttk-1\t"));
    expect(await opened(await runSignature("chat-1", "helper", "hi", undefined, [{ type: "canvas", id: "cv-1" }]))).not.toHaveProperty("attached");
  });

  it("hashes the same vector as the data plane (plane/attached.rs canonical_keeps_the_scoping_kinds_trimmed_and_once)", async () => {
    const items = [
      { type: "canvas", id: "c1" },
      { type: "channel", id: " ch1 ", threadId: " " },
      { type: "channel", id: "ch1", threadId: "t9" },
      { type: "call", id: "c\tx" },
      { type: "call", id: "cl", threadId: "t\nx" },
      { type: "ticket", id: "tk1", threadId: "t1" },
    ];
    const payload = await opened(await runSignature("chat-1", "helper", "hi", undefined, items));
    expect(payload["attached"]).toBe(await sha256Hex("channel\tch1\t\nticket\ttk1\tt1"));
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

// The data plane checks claim `sealedTask` == lowercase hex SHA-256 of the box's decoded bytes,
// and `intakeKey` == its intake public key as text (plane/devices.rs check_run_start).
describe("sealedRunSignature", () => {
  const bytes = crypto.getRandomValues(new Uint8Array(61));
  const box = Buffer.from(bytes).toString("base64url");
  const boxHash = async () => Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");

  it("names the SHA-256 of the box's bytes and the intake key, and no task", async () => {
    const payload = await opened(await sealedRunSignature("chat-1", "helper", box, "intake-public-key"));
    expect(payload).toMatchObject({ op: "run", conversation: "chat-1", agent: "helper", sealedTask: await boxHash(), intakeKey: "intake-public-key", v: 1 });
    expect(payload["sealedTask"]).not.toBe(await sha256Hex(box));
    expect(payload).not.toHaveProperty("task");
    expect(payload).not.toHaveProperty("title");
    expect(payload).not.toHaveProperty("transitKey");
  });

  it("carries the transit key and what was attached, as a task's signature does", async () => {
    const payload = await opened(await sealedRunSignature("chat-1", "helper", box, "intake-public-key", "key.abc", [{ type: "channel", id: "ch-1", threadId: "th-1" }]));
    expect(payload).toMatchObject({ transitKey: "key.abc", attached: await sha256Hex("channel\tch-1\tth-1") });
  });

  it("puts the signature in x-claw-device-signature", async () => {
    const headers = await sealedRunSignatureHeaders("chat-2", "helper", box, "intake-public-key", undefined, undefined, true);
    expect(Object.keys(headers)).toEqual(["x-claw-device-signature"]);
    const payload = await opened(headers["x-claw-device-signature"]!);
    expect(payload).toMatchObject({ conversation: "chat-2", sealedTask: await boxHash(), intakeKey: "intake-public-key", title: true });
    expect(payload).not.toHaveProperty("task");
  });
});

// The data plane starts a run that asks for a chat title only when the claim is the boolean `true`.
describe("a run's title claim", () => {
  it("is true when a title is asked for, and absent otherwise", async () => {
    expect((await opened(await runSignature("chat-1", "helper", "hi", undefined, undefined, true)))["title"]).toBe(true);
    expect((await opened(await runSignatureHeaders("chat-1", "helper", "hi", undefined, undefined, true).then((h) => h["x-claw-device-signature"]!)))["title"]).toBe(true);
    expect((await opened(await runStartSignature({ conversation: "chat-1", agent: "helper", sealedTask: "AAAA", intakeKey: "k", title: true })))["title"]).toBe(true);
    for (const title of [undefined, false]) {
      expect(await opened(await runSignature("chat-1", "helper", "hi", undefined, undefined, title))).not.toHaveProperty("title");
      expect(await opened(await runStartSignature({ conversation: "chat-1", agent: "helper", sealedTask: "AAAA", intakeKey: "k", title }))).not.toHaveProperty("title");
    }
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

// The data plane stores a scheduled job's approval only with an end at most 90 days ahead.
describe("delegationSignature", () => {
  it("names the job's agent, task and when the approval ends: 90 days from now", async () => {
    const now = Math.floor(Date.now() / 1000);
    const payload = await opened(await delegationSignature({ agentId: "agent-1", jobId: "job-1", task: "digest" }));
    expect(payload).toMatchObject({ op: "delegate", agent: "agent-1", job: "job-1", task: await sha256Hex("digest") });
    expect(payload["until"]).toBeGreaterThanOrEqual(now + DELEGATION_SECONDS);
    expect(payload["until"]).toBeLessThanOrEqual(now + DELEGATION_SECONDS + 5);
    expect(DELEGATION_SECONDS).toBeLessThan(90 * 24 * 3600);
  });
});
