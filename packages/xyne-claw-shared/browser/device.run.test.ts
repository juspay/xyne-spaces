import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The device's key lives in IndexedDB in a browser; here it is one in-memory slot.
const code = vi.hoisted(() => ({ prompt: vi.fn() }));
vi.mock("./code-dialog", () => ({ promptForCode: code.prompt }));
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

const { cardRunSignature, cardValuesHash, credentialPlace, CredentialPlaceError, DELEGATION_SECONDS, deviceClient, boundChallenge, canonicalJson, forgetTaskIntake, listTarget, messageRunSignature, prepareChatTurn, runSignature, runSignatureHeaders, sealedRunSignatureHeaders, sha256Hex } =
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
describe("sealedRunSignatureHeaders", () => {
  it("names the SHA-256 of the box's bytes, the intake key and what was attached, and no task", async () => {
    const bytes = crypto.getRandomValues(new Uint8Array(61));
    const box = Buffer.from(bytes).toString("base64url");
    const headers = await sealedRunSignatureHeaders("chat-1", "helper", box, "intake-public-key", "key.abc", [{ type: "channel", id: "ch-1" }]);
    expect(Object.keys(headers)).toEqual(["x-claw-device-signature"]);
    const payload = await opened(headers["x-claw-device-signature"]!);
    const boxHash = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
    expect(payload).toMatchObject({ op: "run", conversation: "chat-1", agent: "helper", sealedTask: boxHash, intakeKey: "intake-public-key", transitKey: "key.abc", attached: await sha256Hex("channel\tch-1\t") });
    expect(payload).not.toHaveProperty("task");
  });
});

describe("prepareChatTurn", () => {
  let intakeKey: string;
  beforeAll(async () => {
    // An intake key made for this test only.
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as CryptoKeyPair;
    intakeKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url");
  });
  const intakeFetch = (status: number, data: Record<string, unknown> = {}) =>
    vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ success: status === 200, data: { keyId: "k1", publicKey: intakeKey, org: "o", user: "u", agent: "a", ...data } }), { status }));
  const turn = (slug: string, text: string, fetch: typeof globalThis.fetch, more: { attached?: { type: string; id: string }[]; localProvider?: string; command?: string } = {}) =>
    prepareChatTurn({ clawApiBase: "https://claw.test", slug, conversationId: "chat-1", text, fetch, ...more });

  it("seals the text and signs the box when claw-auth names an intake key, asking again only once told to forget it", async () => {
    const fetch = intakeFetch(200);
    const { headers, sealedTask } = await turn("sealed-agent", "summarise this", fetch);
    expect(fetch).toHaveBeenCalledWith("https://claw.test/api/v1/agent-chat/sealed-agent/task-intake?conversation=chat-1", { credentials: "include" });
    expect(sealedTask?.keyId).toBe("k1");
    const payload = await opened(headers["x-claw-device-signature"]!);
    expect(payload).toMatchObject({ intakeKey, sealedTask: Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(sealedTask!.sealed, "base64url"))).toString("hex") });
    expect(payload).not.toHaveProperty("task");
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
    await turn("sealed-agent", "again", fetch);
    later.mockRestore();
    expect(fetch).toHaveBeenCalledTimes(1);
    forgetTaskIntake();
    await turn("sealed-agent", "again", fetch);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("seals a command's whole message, and sends and signs only its name", async () => {
    const fetch = intakeFetch(200);
    const cases: [string, string | undefined, string | undefined][] = [
      ["/goal fix the salary report", undefined, "/goal"],
      ["  /Compact", undefined, "/compact"],
      ["please wait /cancel", undefined, "/cancel"],
      ["/stop", undefined, "/stop"],
      ["a poster", "/design", "/design"],
      ["/ goal fix it", undefined, undefined],
      ["/Users/me/file.txt explain this", undefined, undefined],
      ["/unknown thing", undefined, undefined],
    ];
    for (const [text, named, command] of cases) {
      const sent = await turn("commands", text, fetch, { command: named });
      expect(sent.sealedTask, text).toBeDefined();
      expect(sent.command, text).toBe(command);
      const payload = await opened(sent.headers["x-claw-device-signature"]!);
      expect(payload["command"], text).toBe(command);
      expect(payload).not.toHaveProperty("task");
    }
  });

  it("signs the text as sent for a blank message, a local folder or plainOnly", async () => {
    const plain = async (slug: string, text: string, fetch: typeof globalThis.fetch) => {
      const { headers, sealedTask } = await turn(slug, text, fetch);
      expect(sealedTask).toBeUndefined();
      expect(await opened(headers["x-claw-device-signature"]!)).toMatchObject({ task: await sha256Hex(text) });
    };
    const commands = intakeFetch(200);
    await plain("commands", "   ", commands);
    expect(commands).not.toHaveBeenCalled();
    const onDevice = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { plainOnly: true } })));
    await plain("plain-only", "hello", onDevice);
    await plain("plain-only", "hello", onDevice);
    expect(onDevice).toHaveBeenCalledTimes(2); // only a key is kept
    const { sealedTask } = await turn("folder", "hello", commands, { attached: [{ type: "local-folder", id: "f1" }] });
    expect(sealedTask).toBeUndefined();
    expect(commands).not.toHaveBeenCalled();
  });

  it("with the intake given, asks nothing, seals, and signs for the conversation and agent named", async () => {
    const fetch = intakeFetch(200);
    const intake = { keyId: "k1", publicKey: intakeKey, org: "o", user: "u", agent: "a" };
    const { headers, sealedTask } = await prepareChatTurn({ clawApiBase: "https://claw.test", slug: "helper", conversationId: "app_x", text: "summarise", transitKey: "key.abc", intake, fetch });
    expect(fetch).not.toHaveBeenCalled();
    const payload = await opened(headers["x-claw-device-signature"]!);
    expect(payload).toMatchObject({ conversation: "app_x", agent: "helper", transitKey: "key.abc", intakeKey, sealedTask: Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(sealedTask!.sealed, "base64url"))).toString("hex") });
    expect(payload).not.toHaveProperty("task");
    const device = held.value;
    held.value = undefined;
    try {
      await expect(prepareChatTurn({ clawApiBase: "https://claw.test", slug: "helper", conversationId: "app_x", text: "summarise", intake, fetch })).rejects.toMatchObject({ reason: "device-not-approved" });
    } finally {
      held.value = device;
    }
  });

  it("names the local model picked for the turn", async () => {
    const fetch = intakeFetch(200);
    await turn("picked", "hello", fetch, { localProvider: "local-harness:codex-cli" });
    expect(String(fetch.mock.calls[0]![0])).toBe("https://claw.test/api/v1/agent-chat/picked/task-intake?conversation=chat-1&localProvider=local-harness%3Acodex-cli");
  });

  it("rejects when claw-auth gives no clear answer, and asks again on the next turn", async () => {
    for (const status of [401, 404, 502, 503]) {
      await expect(turn("unclear", "hello", intakeFetch(status))).rejects.toMatchObject({ name: "TaskIntakeError", status });
    }
    await expect(turn("unclear", "hello", vi.fn(async () => Promise.reject(new TypeError("offline"))))).rejects.toMatchObject({ status: 0 });
    await expect(turn("unclear", "hello", vi.fn(async () => new Response("<html>")))).rejects.toMatchObject({ status: 200 });
    expect((await turn("unclear", "hello", intakeFetch(200))).sealedTask?.keyId).toBe("k1");
  });

  it("tells the person what a 409 says", async () => {
    const answer = (body: string) => vi.fn(async () => new Response(body, { status: 409 }));
    await expect(turn("no-org", "hello", answer(JSON.stringify({ success: false, error: "Ask an admin." })))).rejects.toMatchObject({ status: 409, message: "Ask an admin." });
    await expect(turn("no-org", "hello", answer("<html>"))).rejects.toMatchObject({ status: 409, message: expect.stringContaining("could not be encrypted") });
  });

  it("rejects when the text cannot be sealed to the key named", async () => {
    await expect(turn("bad-key", "hello", intakeFetch(200, { publicKey: "AAAA" }))).rejects.toThrow();
  });
});

describe("messageRunSignature", () => {
  it("names the agent when given one (the approve-and-run button)", async () => {
    const payload = await opened(await messageRunSignature("conv", "msg", "app-1"));
    expect(payload).toMatchObject({ message: "msg", agent: "app-1" });
  });

  it("names the command the message is, only when it is one", async () => {
    expect(await opened(await messageRunSignature("conv", "msg", undefined, "/clear"))).toMatchObject({ message: "msg", command: "/clear" });
    expect(await opened(await messageRunSignature("conv", "msg"))).not.toHaveProperty("command");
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

// A passkey approves each of these every time; the device key, which signs silently, never does.
describe("deviceClient: what needs a passkey", () => {
  const user = { name: "ana@example.com" };
  const attestation = new TextEncoder().encode("new-passkey");
  const calls: { op: string; body: Record<string, unknown> }[] = [];
  const signed: string[] = [];
  let passkeys: string[];
  let register: Record<string, unknown>;

  /** claw-auth and the data plane: a challenge bound to what the request asks for. */
  const reply = async (op: string, body: Record<string, unknown>): Promise<[number, unknown]> => {
    if (op === "list") return [200, { passkeys: passkeys.map((id) => ({ id, name: "", createdAt: 1 })), devices: [], delegations: [] }];
    if (op === "register") return [200, register];
    if (op === "sandbox-repos-change") return [200, { profiles: [] }];
    if (op === "admins-change") return [200, { admins: [] }];
    if (op !== "challenge") return [200, {}];
    const purpose = body["purpose"] as string;
    if (purpose === "register") return [200, { challenge: "cmVnaXN0ZXI" }];
    if (!passkeys.length) return [409, "no-passkey"];
    const bound = body["passkey"] ?? (body["target"] || body["targets"] ? undefined : await sha256Hex(canonicalJson(body["delegation"] ?? body["share"])));
    const approved = bound ? [bound as string] : purpose === "revoke" ? [body["target"] as string] : ["org-1", ...(body["action"] ? [body["action"] as string] : []), body["targets"] ? await listTarget(body["targets"] as string[]) : body["target"] as string];
    return [200, { challenge: await boundChallenge(purpose as "add-passkey", approved, "n"), nonce: "n", credentialIds: passkeys }];
  };
  beforeEach(() => {
    calls.length = signed.length = 0;
    passkeys = ["b2xk"];
    register = { passkeyId: "bmV3" };
    code.prompt.mockReset();
    const bytes = (s: string) => new TextEncoder().encode(s).buffer;
    vi.stubGlobal("location", { hostname: "claw.test" });
    vi.stubGlobal("PublicKeyCredential", class {});
    vi.stubGlobal("navigator", {
      userAgent: "Chrome/1 Mac OS X",
      credentials: {
        create: vi.fn(async () => ({ id: "bmV3", response: { clientDataJSON: bytes("c"), attestationObject: attestation.buffer } })),
        get: vi.fn(async ({ publicKey: p }: { publicKey: { challenge: Uint8Array } }) => {
          signed.push(Buffer.from(p.challenge).toString("base64url"));
          return { id: "b2xk", response: { clientDataJSON: bytes("c"), authenticatorData: bytes("a"), signature: bytes("s") } };
        }),
      },
    });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const [op, body] = [url.split("/").pop()!, JSON.parse(String(init.body)) as Record<string, unknown>];
      calls.push({ op, body });
      const [status, data] = await reply(op, body);
      return new Response(JSON.stringify(status === 200 ? { success: true, data } : { success: false, error: data }), { status });
    }));
  });
  afterEach(() => void vi.unstubAllGlobals());
  const sent = (op: string) => calls.filter((c) => c.op === op).map((c) => c.body);
  const vouch = vi.fn(async (_challenge: string, _passkey: string) => "vouch");
  const client = () => deviceClient("https://claw.test/devices", vouch);

  it("a scheduled job: its agent, task, workspace and an end 90 days from now", async () => {
    const now = Math.floor(Date.now() / 1000);
    await client().delegate(user, { agentId: "agent-1", jobId: "job-1", task: "digest", workspaceId: "ws1" });
    const [body] = sent("delegate") as [{ delegation: Record<string, number>; challenge: string; deviceSignature?: string }];
    expect(body.delegation).toMatchObject({ agent: "agent-1", job: "job-1", task: await sha256Hex("digest"), workspace: "ws1" });
    expect(body.delegation["until"]).toBeGreaterThanOrEqual(now + DELEGATION_SECONDS);
    expect(body.delegation["until"]).toBeLessThanOrEqual(now + DELEGATION_SECONDS + 5);
    expect(DELEGATION_SECONDS).toBeLessThan(90 * 24 * 3600);
    expect(body).not.toHaveProperty("deviceSignature");
    expect(signed).toEqual([await boundChallenge("delegate", [await sha256Hex(canonicalJson(body.delegation))], "n")]);
  });

  it("a connection, which ends too", async () => {
    await client().delegateConnection(user, { server: "github", feature: "app-connectors" });
    expect(sent("delegate-connection")[0]).toMatchObject({ delegation: { server: "github", feature: "app-connectors", until: expect.any(Number) }, challenge: signed[0] });
  });

  it("sharing a key: the one on screen, to the shared key made for it", async () => {
    const from = credentialPlace.agentKey("agent-5", "claude");
    const share = { from: "creds/agent/claude", fromAgent: "agent-5", to: "creds/shared/sh-1" };
    const approval = await client().approveShare(user, from, { needsApproval: true, sharedId: "sh-1", share });
    expect(sent("challenge")).toEqual([{ purpose: "share", share }]);
    expect(signed).toEqual([await boundChallenge("share", [await sha256Hex(canonicalJson(share))], "n")]);
    expect(approval).toMatchObject({ challenge: signed[0], assertion: { id: "b2xk" } });
  });

  it("asks for no passkey when the reply to a share names another key", async () => {
    const from = credentialPlace.agentKey("agent-5", "claude");
    const share = { from: "creds/agent/claude", fromAgent: "agent-5", to: "creds/shared/sh-1" };
    for (const other of [{ ...share, from: "creds/user/claude" }, { ...share, fromAgent: "agent-6" }, { ...share, to: "creds/shared/sh-2" }]) {
      await expect(client().approveShare(user, from, { needsApproval: true, sharedId: "sh-1", share: other })).rejects.toThrow(CredentialPlaceError);
    }
    expect(calls).toEqual([]);
    expect(signed).toEqual([]);
  });

  it("says so when this browser can't use a passkey to share a key", async () => {
    vi.stubGlobal("PublicKeyCredential", undefined);
    const share = { from: "creds/user/claude", to: "creds/shared/sh-1" };
    await expect(client().approveShare(user, credentialPlace.userKey("claude"), { needsApproval: true, sharedId: "sh-1", share })).rejects.toMatchObject({ reason: "passkeys-unsupported" });
  });

  it("another passkey, by the hash of its attestation, skipping those the user has", async () => {
    await client().addPasskey(user);
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256", attestation)).toString("hex");
    expect(signed).toEqual([await boundChallenge("add-passkey", [hash], "n")]);
    expect(sent("register")[0]).toMatchObject({ credential: { id: "bmV3" }, approval: { challenge: signed[0] } });
    expect(vi.mocked(navigator.credentials.create).mock.calls[0]![0]!.publicKey!.excludeCredentials).toHaveLength(1);
    expect(vouch).not.toHaveBeenCalled();
  });

  it("removing one, and an admin's reset of a member's", async () => {
    await client().removePasskey(user, "b2xk");
    expect(sent("revoke")[0]).toMatchObject({ passkeyId: "b2xk", challenge: await boundChallenge("remove-passkey", ["b2xk"], "n") });
    await client().resetPasskeys(user, "org-1", "claw-user-2");
    expect(sent("passkeys-reset")[0]).toMatchObject({ target: "claw-user-2", challenge: await boundChallenge("passkeys-reset", ["org-1", "claw-user-2"], "n") });
  });

  it("a sandbox profile, with its template and every repo; and its removal", async () => {
    const target = "app app-template github.com/acme/a github.com/acme/b";
    await client().addSandboxRepos(user, "org-1", { profile: "app", template: "app-template", repos: ["github.com/acme/b", "github.com/acme/a", "github.com/acme/b"] });
    expect(sent("challenge")[0]).toEqual({ purpose: "org-admin", action: "sandbox-repo-add", target });
    expect(sent("sandbox-repos-change")[0]).toMatchObject({ action: "sandbox-repo-add", target, challenge: signed[0] });
    await client().removeSandboxRepos(user, "org-1", "app");
    expect(sent("sandbox-repos-change")[1]).toMatchObject({ action: "sandbox-repo-remove", target: "app", challenge: signed[1] });
    expect(signed).toEqual([
      await boundChallenge("org-admin", ["org-1", "sandbox-repo-add", target], "n"),
      await boundChallenge("org-admin", ["org-1", "sandbox-repo-remove", "app"], "n"),
    ]);
  });

  it("a connector's address, for the org the admin approves it in", async () => {
    const target = "acme https://mcp.acme.example";
    const header = await client().connectorAddressPasskey(user, "org-1", target);
    expect(sent("challenge")).toEqual([{ purpose: "org-address", action: "mcp-connector-approve", target }]);
    expect(signed).toEqual([await boundChallenge("org-address", ["org-1", "mcp-connector-approve", target], "n")]);
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toMatchObject({ challenge: signed[0], assertion: { id: "b2xk" } });
    // The data plane's challenge names org-1, so for another org nothing is signed.
    await expect(client().connectorAddressPasskey(user, "org-2", target)).rejects.toMatchObject({ reason: "challenge-not-bound" });
    expect(signed).toHaveLength(1);
  });

  it("an agent admin's action, for the org it is in", async () => {
    const header = await client().agentAdminPasskey(user, "org-1", "agent-promote", "helper");
    expect(sent("challenge")).toEqual([{ purpose: "agent-admin", action: "agent-promote", target: "helper" }]);
    // The same lines as the data plane's bound_challenge: the purpose, the org, the action, the target, the nonce.
    const text = "claw-webauthn/v1\nagent-admin\norg-1\nagent-promote\nhelper\nn";
    expect(signed).toEqual([Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("base64url")]);
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toMatchObject({ challenge: signed[0], assertion: { id: "b2xk" } });
    await expect(client().agentAdminPasskey(user, "org-2", "agent-promote", "helper")).rejects.toMatchObject({ reason: "challenge-not-bound" });
  });

  it("several admins added with one approval, which names how many and the hash of who", async () => {
    const targets = ["user-3", "user-2"];
    await client().addOrgAdmins(user, "org-1", targets);
    expect(sent("challenge")).toEqual([{ purpose: "org-admin", action: "org-admin-add-list", targets }]);
    const sha256 = async (text: string) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
    // The same lines as the data plane's: sorted ids, one per line.
    const list = `2 ${(await sha256("user-2\nuser-3")).toString("hex")}`;
    expect(signed).toEqual([(await sha256(`claw-webauthn/v1\norg-admin\norg-1\norg-admin-add-list\n${list}\nn`)).toString("base64url")]);
    expect(sent("admins-change")).toEqual([expect.objectContaining({ action: "org-admin-add-list", targets, challenge: signed[0] })]);
  });

  it("each revoke names the one thing it ends", async () => {
    const cases = [
      [{ deviceId: "dev_1" }, "device:dev_1"],
      [{ delegationId: "dlg_1" }, "delegation:dlg_1"],
      [{ server: "github", feature: "app-connectors" }, "connection:github:app-connectors"],
      [{ all: true }, "all"],
    ] as const;
    for (const [ending, target] of cases) {
      await client().revoke(user, ending);
      const challenge = await boundChallenge("revoke", [target], "n");
      expect(sent("challenge").at(-1)).toEqual({ purpose: "revoke", target });
      expect(sent("revoke").at(-1)).toMatchObject({ target, challenge });
      expect(signed.at(-1)).toBe(challenge);
    }
  });

  it("a revoke with no passkey left sets none up", async () => {
    passkeys = [];
    await client().revoke(user, { all: true });
    expect(calls.map((c) => c.op)).toEqual(["challenge"]);
  });

  it("a first passkey is vouched for by its hash, then waits for the emailed code", async () => {
    passkeys = [];
    register = { emailCode: { id: "enr_1", sentTo: "an***@example.com" } };
    code.prompt.mockImplementation(async (p: { sentTo: string; confirm: (c: string) => Promise<void>; resend: () => Promise<void> }) => {
      expect(p.sentTo).toBe("an***@example.com");
      await p.resend();
      await p.confirm("123456");
      passkeys = ["bmV3"];
    });
    await client().delegateConnection(user, { server: "github", feature: "app-connectors" });
    const hash = Buffer.from(await crypto.subtle.digest("SHA-256", attestation)).toString("hex");
    expect(vouch).toHaveBeenCalledWith("cmVnaXN0ZXI", hash);
    expect(calls.map((c) => c.op)).toEqual(["challenge", "challenge", "register", "register-resend", "register-confirm", "challenge", "delegate-connection"]);
    expect(sent("register-confirm")[0]).toEqual({ id: "enr_1", code: "123456" });
  });
});
