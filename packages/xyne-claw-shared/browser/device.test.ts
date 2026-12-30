import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  argsHash,
  boundChallenge,
  canonicalJson,
  credentialPlace,
  CredentialPlaceError,
  deviceClient,
  deviceCode,
  isDeviceKey,
  intakeAad,
  isSealedText,
  oauthStartSignature,
  ownChallenge,
  sealConnectorFields,
  sealTask,
  sealText,
  sealTypedKey,
  sha256Hex,
  taskAad,
  textActivateSignature,
  textAad,
  textCopySignature,
  signedTextDelete,
  removedFileTexts,
  CONFIG_CHANGED, intakeFor,
  withSealedTexts,
  textSlot,
  textEditSignature,
  textOpenSignature,
  textSignature,
  type TextIntake,
} from "./device";
import { aesOpen, aesSeal, openingKey, sealingKey } from "./sealed-box";
import { b64url, enc, unb64url } from "./util";

// The device's key lives in IndexedDB in a browser; here it is one in-memory slot.
const held = vi.hoisted(() => ({ value: undefined as unknown }));
/** The slot of a key waiting to be approved in a browser. */
const waiting = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("./util", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./util")>()),
  keySlot: (name: string) => {
    const s = name.endsWith("-pending") ? waiting : held;
    return { get: async () => s.value, put: async (v: unknown) => void (s.value = v), clear: async () => void (s.value = undefined) };
  },
}));

// The same vectors as the data plane's and claw-auth's tests: the browser signs argsHash, the
// data plane hashes the argsJson bytes claw-auth sends, so they must agree byte for byte.
describe("argsHash", () => {
  it("hashes the canonical JSON (sorted keys, arrays in order, no whitespace)", async () => {
    const params = { b: 1, a: [2, { d: 3, c: 4 }] };
    const canonical = '{"a":[2,{"c":4,"d":3}],"b":1}';
    expect(canonicalJson(params)).toBe(canonical);
    expect(await argsHash(params)).toBe(await sha256Hex(canonical));
  });

  it("is the same for the same arguments in any key order", async () => {
    expect(await argsHash({ x: "1", y: { q: true, p: null } })).toBe(await argsHash({ y: { p: null, q: true }, x: "1" }));
  });

  it("hashes missing arguments as an empty object", async () => {
    expect(await argsHash(undefined)).toBe(await sha256Hex("{}"));
  });

  it("matches a known SHA-256", async () => {
    expect(await sha256Hex("{}")).toBe("44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
  });
});

describe("sealed box", () => {
  const dec = new TextDecoder();

  it("round-trips, and is bound to its info and AAD", async () => {
    // A recipient key made for this test only.
    const recipient = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as CryptoKeyPair;
    const point = new Uint8Array(await crypto.subtle.exportKey("raw", recipient.publicKey));
    const { epk, key } = await sealingKey(point, "claw-test/v1");
    const box = await aesSeal(key, "claw-test/v1|a", enc.encode("sealed-box"));
    const open = async (info: string, aad: string) => dec.decode(await aesOpen(await openingKey(recipient.privateKey, point, epk, info), aad, box));
    expect(await open("claw-test/v1", "claw-test/v1|a")).toBe("sealed-box");
    await expect(open("claw-other/v1", "claw-test/v1|a")).rejects.toThrow();
    await expect(open("claw-test/v1", "claw-test/v1|b")).rejects.toThrow();
  });
});

describe("sealConnectorFields", () => {
  it("seals the typed fields for the row and server on screen", async () => {
    const recipient = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as CryptoKeyPair;
    const point = new Uint8Array(await crypto.subtle.exportKey("raw", recipient.publicKey));
    const box = await sealConnectorFields({ keyId: "k1", publicKey: b64url(point), org: "o", user: "u", path: "creds/mcp/user/s", kind: "mcp:asana" }, credentialPlace.userConnector({ id: "s", type: "asana" }), { token: "typed" });
    const key = await openingKey(recipient.privateKey, point, unb64url(box.epk), "claw-credential/v1");
    const text = new TextDecoder().decode(await aesOpen(key, "claw-credential/v1|k1|o|u||creds/mcp/user/s|mcp:asana", unb64url(box.sealed)));
    expect(JSON.parse(text)).toEqual({ fields: { token: "typed" } });
  });
});

// The same places as claw-auth's provider-credential-scope.ts and mcp-credential-vault.ts.
describe("credentialPlace", () => {
  const server = { id: "srv", type: "asana" };

  it("names each credential a person can save", () => {
    expect(credentialPlace.userKey("claude")).toEqual({ path: "creds/user/claude", kind: "claude" });
    expect(credentialPlace.userKey("claude", "api_key").kind).toBe("claude");
    expect(credentialPlace.userKey("codex", "oauth_token")).toEqual({ path: "creds/user/codex", kind: "codex-oauth" });
    expect(credentialPlace.agentKey("agent-5", "claude", "oauth_token")).toEqual({ path: "creds/agent/claude", kind: "claude-oauth", agent: "agent-5", owner: "agent" });
    expect(credentialPlace.userConnector(server)).toEqual({ path: "creds/mcp/user/srv", kind: "mcp:asana" });
    expect(credentialPlace.agentConnector("agent-5", server, "prod")).toEqual({ path: "creds/mcp/agent/srv/prod", kind: "mcp:asana", agent: "agent-5", owner: "agent" });
    expect(credentialPlace.subagentConnector("def-1", server, "prod")).toEqual({ path: "creds/mcp/subagent/srv/prod", kind: "mcp:asana", agent: "def-1", owner: "subagent" });
    expect(credentialPlace.orgConnector(server)).toEqual({ path: "creds/mcp/global/srv", kind: "mcp:asana", owner: "org" });
  });

  it("seals only for the credential on screen", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as CryptoKeyPair;
    const publicKey = b64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
    const place = credentialPlace.agentConnector("agent-5", server, "prod");
    const intake = { keyId: "k1", publicKey, org: "o", user: "agent", agent: "agent-5", path: place.path, kind: place.kind };
    await expect(sealConnectorFields(intake, place, { token: "typed" })).resolves.toHaveProperty("sealed");
    for (const other of [
      { path: "creds/mcp/user/srv" },
      { path: "creds/mcp/agent/srv/default" },
      { path: "creds/mcp/agent/other/prod" },
      { kind: "mcp:github" },
      { agent: "agent-6" },
      { agent: undefined },
      { user: "subagent" },
    ]) {
      await expect(sealConnectorFields({ ...intake, ...other }, place, { token: "typed" })).rejects.toThrow(CredentialPlaceError);
    }
    const mine = { keyId: "k1", publicKey, org: "o", user: "u", path: "creds/user/claude", kind: "claude" };
    const typed = { value: "typed" };
    await expect(sealTypedKey(mine, credentialPlace.userKey("claude"), typed)).resolves.toHaveProperty("sealed");
    for (const other of [{ agent: "agent-5" }, { path: "creds/user/codex" }, { kind: "claude-oauth" }]) {
      await expect(sealTypedKey({ ...mine, ...other }, credentialPlace.userKey("claude"), typed)).rejects.toThrow(/nothing was saved/);
    }
  });
});

// The data plane opens a task box with info `claw-task/v1` and the AAD its credentials.rs
// task_aad builds: a compact JSON array of the intake key's id, the run's owner and conversation.
describe("sealTask", () => {
  const dec = new TextDecoder();

  it("seals the task's UTF-8 text for the intake key, the run's owner and its conversation", async () => {
    // An intake key made for this test only.
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as CryptoKeyPair;
    const point = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const intake = { keyId: "intake-1", publicKey: b64url(point), org: "org-a", user: "user-1", agent: "agent-1" };
    const task = "  Summarise the thread, then ask @Ana ✓ \n";
    const box = await sealTask(intake, "conv-1", task);
    expect(Object.keys(box).sort()).toEqual(["epk", "keyId", "sealed"]);
    const aad = '["claw-task/v1","intake-1","org-a","user-1","agent-1","conv-1"]';
    expect(taskAad(intake, "conv-1")).toBe(aad);
    const open = async (info: string, with_: string) => dec.decode(await aesOpen(await openingKey(pair.privateKey, point, unb64url(box.epk), info), with_, unb64url(box.sealed)));
    expect(await open("claw-task/v1", aad)).toBe(task);
    await expect(open("claw-credential/v1", aad)).rejects.toThrow();
    await expect(open("claw-task/v1", taskAad(intake, "conv-2"))).rejects.toThrow();
  });

  it("names no agent as an empty string, and refuses a blank task", async () => {
    const intake = { keyId: "intake-1", publicKey: "", org: "org-a", user: 'user "1"' };
    expect(taskAad(intake, "conv-1")).toBe('["claw-task/v1","intake-1","org-a","user \\"1\\"","","conv-1"]');
    for (const blank of ["", " \n\t "]) await expect(sealTask(intake, "conv-1", blank)).rejects.toThrow("blank");
  });
});

describe("isSealedText", () => {
  it("is true only for a whole string that is one reference marker", () => {
    const marker = `⟦ref:r_${"0a".repeat(12)}⟧`;
    expect(isSealedText(marker)).toBe(true);
    for (const other of [` ${marker}`, `${marker}${marker}`, "⟦ref:r_123⟧", "hello", undefined, 1]) expect(isSealedText(other)).toBe(false);
  });
});

// The data plane's devices.rs bound_challenge computes the same (tests/plane.rs pins these values too).
describe("boundChallenge", () => {
  it("matches the data plane's for a device key, an admin action, an org admin change and a grant", async () => {
    expect(await boundChallenge("approve", ["device-key-1"], "nonce-1")).toBe("4_yUfzsEP6u-1xGRW98zMfpmyWOvSkvbe21TuHCSXHI");
    expect(await boundChallenge("admin", ["POST", "/admin/roles#00"], "nonce-2")).toBe("CL-eXDB66Gv_NyoKT_7-C9inQk82XIRV1fDNSUNacOE");
    expect(await boundChallenge("org-admin", ["org-1", "org-admin-add", "claw-user-2"], "nonce-3")).toBe("-kdihNwyDzGs3G3SXKQHSgxILaHXljAYTH3v0i_ZWPk");
    // A grant of someone else's connections: approved by the SHA-256 of the grants' canonical JSON.
    expect(canonicalJson([{ server: "github", credential: "agent:agent-6" }])).toBe('[{"credential":"agent:agent-6","server":"github"}]');
    const grants = await sha256Hex(canonicalJson([{ server: "github", credential: "agent:agent-6" }]));
    expect(grants).toBe("1dbc3e81c2b7bc4b0558e8617ac90e0f38f85be55760aa29cd674c96f5024cdc");
    expect(await boundChallenge("agent-grant", ["org-1", "agent-grant-add", "agent-5", grants], "nonce-5")).toBe("8iBR2Rr6PQ7A-xOpr7HY2w0kkeS5S7JaAhabKcWqS-4");
  });

  it("matches the data plane's for a passkey added, removed or reset, and a delegation", async () => {
    expect(await boundChallenge("org-address", ["org-1", "mcp-connector-approve", "acme https://mcp.acme.example"], "nonce-10")).toBe("XM5QqQ1x0IBP89TqEUEcetkWR5iu_DiEluW6YkzYj3c");
    expect(await boundChallenge("add-passkey", ["ab".repeat(32)], "nonce-6")).toBe("3XZkFS1fKzT8nCVIb5FrupJOjW8FPhV6j3G8tYK4V3c");
    expect(await boundChallenge("remove-passkey", ["cred-1"], "nonce-7")).toBe("1HosrOR2wNgddpN5iuk-aH17S6m_CNr8DqRJEaOQ9NY");
    expect(await boundChallenge("passkeys-reset", ["org-1", "claw-user-2"], "nonce-8")).toBe("NBGWb9UiKvQCcXCl0eiZNO98Uc1ZbsE8eCjjfy8JKa8");
    // A delegation: approved by the SHA-256 of its canonical JSON.
    const delegation = await sha256Hex(canonicalJson({ until: 1800000000, agent: "agent-1", job: "job-1", label: "Daily digest", task: await sha256Hex("digest") }));
    expect(delegation).toBe("d01e62327ba6c5bd3d2114cd9e881a37b4097b7c64a3590272584dea945f0d96");
    expect(await boundChallenge("delegate", [delegation], "nonce-9")).toBe("xSfA8NBy9I--44byGP5l4s6k_wV39kE0rwS1jblKyMU");
    const share = await sha256Hex(canonicalJson({ to: "creds/shared/sh-1", from: "creds/agent/claude", fromAgent: "agent-5" }));
    expect(share).toBe("fad64a3717939dee21dfdafd32d7bd034e51f4dccd93e35c622103044ccee84e");
    expect(await boundChallenge("share", [share], "nonce-10")).toBe("FCJV9EP1LO4lavR_nPesfLiKAXbNJJBPtTNlm5YjY8k");
  });
});

describe("ownChallenge", () => {
  const withChallenge = async (purpose: "approve" | "admin", approved: string[]) => ({ challenge: await boundChallenge(purpose, approved, "n1"), nonce: "n1", credentialIds: [] });

  it("returns the challenge for this browser's own key", async () => {
    const c = await withChallenge("approve", ["key-of-this-browser"]);
    expect(await ownChallenge(c, "approve", ["key-of-this-browser"])).toBe(c.challenge);
  });

  it("refuses a challenge for another device key (one claw-auth put in the request)", async () => {
    const c = await withChallenge("approve", ["key-claw-auth-chose"]);
    await expect(ownChallenge(c, "approve", ["key-of-this-browser"])).rejects.toMatchObject({ reason: "challenge-not-bound" });
  });

  it("refuses a challenge for another admin action or target", async () => {
    const c = await withChallenge("admin", ["DELETE", "/admin/roles#00"]);
    await expect(ownChallenge(c, "admin", ["POST", "/admin/roles#00"])).rejects.toMatchObject({ reason: "challenge-not-bound" });
  });

  it("refuses an org admin challenge for another org, change or person", async () => {
    const c = { challenge: await boundChallenge("org-admin", ["org-2", "org-admin-add", "claw-user-2"], "n1"), nonce: "n1", credentialIds: [] };
    await expect(ownChallenge(c, "org-admin", ["org-1", "org-admin-add", "claw-user-2"])).rejects.toMatchObject({ reason: "challenge-not-bound" });
    await expect(ownChallenge(c, "admin", ["org-admin-add", "claw-user-2"])).rejects.toMatchObject({ reason: "challenge-not-bound" });
    expect(await ownChallenge(c, "org-admin", ["org-2", "org-admin-add", "claw-user-2"])).toBe(c.challenge);
  });

  it("refuses a challenge with no nonce (a random one, as before)", async () => {
    await expect(ownChallenge({ challenge: "random", credentialIds: [] }, "approve", ["k"])).rejects.toMatchObject({ reason: "challenge-not-bound" });
  });
});

// texts/put, open-for, activate, copy and edits (plane/texts.rs, devices.rs): the box's AAD and
// each signature's claims must be what the data plane rebuilds, byte for byte.
describe("agent texts", () => {
  const dec = new TextDecoder();
  const canary = "CANARY-prompt-9f2c";
  let recipient: CryptoKeyPair;
  let point: Uint8Array<ArrayBuffer>;
  let devicePublic: CryptoKey;
  let intake: TextIntake;

  beforeAll(async () => {
    recipient = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as CryptoKeyPair;
    point = new Uint8Array(await crypto.subtle.exportKey("raw", recipient.publicKey));
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    devicePublic = pair.publicKey;
    held.value = { id: "dev1", privateKey: pair.privateKey, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
    const publicKey = Buffer.from(point).toString("base64url");
    intake = { keyId: "intake-1", publicKey, org: "o1", owner: { user: "agent", agent: "cm1" }, kind: "agent-prompt", slot: "agents/cm1/prompt", base: 3 };
  });

  /** The signed payload, after checking the signature with the device's public key. */
  async function payload(signature: string): Promise<Record<string, unknown>> {
    const [id, body, sig] = signature.split(".");
    expect(id).toBe("dev1");
    const bytes = Buffer.from(body!, "base64url");
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, devicePublic, Buffer.from(sig!, "base64url"), bytes)).toBe(true);
    return JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
  }

  it.each([
    [{ owner: { user: "agent", agent: "cm1" }, base: 3 }, "claw-text/v1|intake-1|o1|agent|cm1|agent-prompt|agents/cm1/prompt|3"],
    [{ owner: { user: "org" }, base: undefined }, "claw-text/v1|intake-1|o1|org||agent-prompt|agents/cm1/prompt|"],
    [{ owner: { user: "u1" }, kind: "user-instructions", slot: "user_agent_instructions/u1/daily-brief", base: undefined }, "claw-text/v1|intake-1|o1|u1||user-instructions|user_agent_instructions/u1/daily-brief|"],
  ])("textAad %#", (over, aad) => {
    expect(textAad({ ...intake, ...over } as TextIntake)).toBe(aad);
  });

  it("seals { text } for the intake's owner, kind, slot and base only", async () => {
    const box = await sealText(intake, canary);
    expect(box.keyId).toBe("intake-1");
    const open = async (info: string, aad: string) =>
      dec.decode(await aesOpen(await openingKey(recipient.privateKey, point, unb64url(box.epk), info), aad, unb64url(box.sealed)));
    expect(JSON.parse(await open("claw-text/v1", textAad(intake)))).toEqual({ text: canary });
    // Never as a credential box, nor relabelled to another slot, owner or base.
    await expect(open("claw-credential/v1", textAad(intake))).rejects.toThrow();
    await expect(open("claw-text/v1", intakeAad({ ...intake, user: "agent", path: intake.slot }))).rejects.toThrow();
    await expect(open("claw-text/v1", textAad({ ...intake, slot: "skills/s1/body" }))).rejects.toThrow();
    await expect(open("claw-text/v1", textAad({ ...intake, owner: { user: "org" } }))).rejects.toThrow();
    await expect(open("claw-text/v1", textAad({ ...intake, base: 4 }))).rejects.toThrow();
  });

  it("signs the box's SHA-256, never the text", async () => {
    const box = await sealText(intake, canary);
    const signed = await textSignature({ org: intake.org, kind: intake.kind, slot: intake.slot, box: box.sealed, base: 3, activate: true });
    const p = await payload(signed);
    const sealed = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", unb64url(box.sealed))), (b) => b.toString(16).padStart(2, "0")).join("");
    expect(p).toMatchObject({ op: "text", org: intake.org, kind: "agent-prompt", slot: "agents/cm1/prompt", sealed, base: 3, activate: true, v: 1 });
    expect(signed).not.toContain(canary);
    expect(Buffer.from(signed.split(".")[1]!, "base64url").toString()).not.toContain(canary);
    expect(await payload(await textSignature({ org: undefined, kind: "skill-body", slot: "skills/s1/body", box: box.sealed, activate: false }))).not.toHaveProperty("base");
    const files = [{ relativePath: "a.md", textId: "t_a", skillId: "s1" }, { relativePath: "b.md", textId: "t_b", skillId: "s1" }, { relativePath: "c.md", skillId: "s1" }];
    expect(await removedFileTexts("s1", files, [{ relativePath: "./a.md" }])).toEqual([{ id: "t_b", kind: "skill-file", slot: `skills/s1/files/${(await sha256Hex("b.md")).slice(0, 32)}` }]);
    expect(await removedFileTexts("s1", [{ relativePath: "./a.md", textId: "t_a", skillId: "s1" }], [{ relativePath: "a.md" }])).toEqual([]);
    for (const other of ["s2", undefined]) await expect(removedFileTexts("s1", [...files, { relativePath: "a.md", textId: "t_x", skillId: other }], [])).rejects.toThrow(/another skill/);
  });

  it.each([
    ["text-open", () => textOpenSignature("o1", "k1.pt", ["t_a", "t_b@2"]), async () => ({ org: "o1", transitKey: "k1.pt", texts: await sha256Hex("t_a\nt_b@2") })],
    ["text-activate", () => textActivateSignature("o1", { id: "t_a", kind: "agent-prompt", slot: "agents/a1/prompt" }, 4, "activate"), async () => ({ org: "o1", id: "t_a", kind: "agent-prompt", slot: "agents/a1/prompt", version: 4, action: "activate" })],
    ["text-activate", () => textActivateSignature("o1", { id: "t_a", kind: "skill-body", slot: "skills/s1/body" }, 5, "reject"), async () => ({ id: "t_a", kind: "skill-body", slot: "skills/s1/body", version: 5, action: "reject" })],
    ["text-copy", () => textCopySignature("o1", "t_a@2", "agents/cm2/prompt"), async () => ({ org: "o1", from: "t_a@2", toSlot: "agents/cm2/prompt" })],
    [
      "text-delete",
      async () => (await signedTextDelete("o1", [{ id: "t_b", kind: "skill-file", slot: "s/b" }, { id: "t_a", kind: "agent-setting", slot: "s/a", version: 2 }])).deviceSignature,
      async () => ({ org: "o1", texts: await sha256Hex("t_a|agent-setting|s/a|2\nt_b|skill-file|s/b|") }),
    ],
    ["text-edit", () => textEditSignature("o1", "t_a", 3, [{ oldText: "a", newText: "b" }]), async () => ({ org: "o1", id: "t_a", base: 3, edits: await sha256Hex('[{"newText":"b","oldText":"a"}]') })],
  ])("%s claims", async (op, sign, claims) => {
    expect(await payload(await sign())).toMatchObject({ op, ...(await claims()), v: 1 });
  });

  it("oauth-start names the picked connector and the credential, and only a person's own", async () => {
    const google = { keyId: "k", publicKey: "p", org: "org-a", user: "u1", path: "creds/mcp/user/srv-google", kind: "mcp:google" };
    expect(await payload(await oauthStartSignature(google, "google"))).toMatchObject({ op: "oauth-start", org: "org-a", user: "u1", path: "creds/mcp/user/srv-google", kind: "mcp:google" });
    await expect(oauthStartSignature(google, "slack")).rejects.toThrow(/another connector/);
    await expect(oauthStartSignature({ ...google, path: "creds/mcp/global/srv-google" }, "google")).rejects.toThrow(/another connector/);
  });

  it("binds the open order and the edits, and carries no edit text", async () => {
    const [ab, ba] = await Promise.all([textOpenSignature("o1", "k", ["t_a", "t_b"]), textOpenSignature("o1", "k", ["t_b", "t_a"])]);
    expect((await payload(ab))["texts"]).not.toBe((await payload(ba))["texts"]);
    const e1 = await textEditSignature("o1", "t_a", 3, [{ oldText: canary, newText: "x" }]);
    const e2 = await textEditSignature("o1", "t_a", 3, [{ newText: "x", oldText: canary }]);
    expect((await payload(e1))["edits"]).toBe((await payload(e2))["edits"]);
    expect(Buffer.from(e1.split(".")[1]!, "base64url").toString()).not.toContain(canary);
    expect((await payload(await textEditSignature("o1", "t_a", 3, [{ oldText: canary, newText: "y" }])))["edits"]).not.toBe((await payload(e1))["edits"]);
  });

  // The slots of claw-auth's textTarget (its data-plane.test.ts lists the same).
  it("names each row's slot as claw-auth does", async () => {
    expect([
      textSlot.agentPrompt("a1"), textSlot.agentSetting("a1", "planModePrompt"), textSlot.subagentPrompt("d1"), textSlot.subagentSamples("d1"), textSlot.skillBody("s1"),
      await textSlot.skillFile("s1", "./docs/a.md"), textSlot.sharedMemoryFile("helper", "n.md"), textSlot.project("p1"), textSlot.loop("l1", "judge"),
      textSlot.scheduledJob("j1", "label"), textSlot.requestNote("r1"), textSlot.connectorNote("c1"), textSlot.delegationReason("a1", "a2"),
    ]).toEqual([
      "agents/a1/prompt", "agents/a1/setting/planModePrompt", "subagent_definitions/d1/prompt", "subagent_definitions/d1/samples", "skills/s1/body",
      `skills/s1/files/${(await sha256Hex("docs/a.md")).slice(0, 32)}`, "agent_memory_files/helper/-/n.md", "chat_projects/p1", "loop_command_definitions/l1/judge",
      "scheduled_jobs/j1/label", "agent_requests/r1/note", "custom_connectors/c1/note", "agent_delegation_grants/a1/a2/reason",
    ]);
  });

  it("checks every text of a save before it seals the first", async () => {
    const seal = vi.fn(async (_kind: string, _target: object, text: string) => ({ sealed: text }));
    const fields = { designMd: ["design-system", {}], tokensCss: ["design-tokens", {}], reason: ["delegation-reason", {}] } as Parameters<typeof withSealedTexts>[1];
    const marker = `⟦text:t_${"a".repeat(24)}⟧`;
    await expect(withSealedTexts({ designMd: "# Acme", tokensCss: "x".repeat(64_001) }, fields, seal)).rejects.toThrow(/at most 64,000/);
    await expect(withSealedTexts({ designMd: "x".repeat(32_001) }, fields, seal)).rejects.toThrow(/at most 32,000/);
    await expect(withSealedTexts({ reason: "x".repeat(1_001) }, fields, seal)).rejects.toThrow(/at most 1,000/);
    await expect(withSealedTexts({ designMd: "# Acme", tokensCss: `${marker} more` }, fields, seal)).rejects.toThrow(/Approve this browser first/);
    expect(seal).not.toHaveBeenCalled();
    expect(await withSealedTexts({ designMd: "# Acme" }, fields, seal)).toEqual({ designMd: { sealed: "# Acme" } });
    await withSealedTexts({ reason: "Why" }, { reason: ["delegation-reason", { calleeSlug: "b" }, textSlot.delegationReason("a1", "a2")] }, seal);
    expect(seal).toHaveBeenLastCalledWith("delegation-reason", { calleeSlug: "b" }, "Why", "agent_delegation_grants/a1/a2/reason");
  });

  it("seals only for the text it asked for", () => {
    expect(intakeFor(intake, "agent-prompt", intake.slot)).toBe(intake);
    expect(() => intakeFor(intake, "agent-setting")).toThrow(/another text/);
    expect(() => intakeFor(intake, "agent-prompt", "agents/cm2/prompt")).toThrow(/another text/);
  });

  it("seals only on the version the page loaded, or on none when it loaded none", () => {
    const at = { ...intake, base: 2 };
    const { base: _b, ...first } = at;
    expect(intakeFor(at, "agent-prompt", undefined, undefined, 2)).toBe(at);
    expect(intakeFor(first, "agent-prompt", undefined, undefined, null)).toBe(first);
    for (const base of [1, null]) expect(() => intakeFor(at, "agent-prompt", undefined, undefined, base)).toThrow(CONFIG_CHANGED);
  });

  it("refuses to sign without an approved device", async () => {
    const kept = held.value;
    held.value = undefined;
    await expect(textActivateSignature("o1", { id: "t_a", kind: "agent-prompt", slot: "agents/a1/prompt" }, 1, "activate")).rejects.toMatchObject({ status: 403, reason: "device-not-approved" });
    held.value = kept;
  });
});

// An app that can't use passkeys has its device key approved in the user's browser.
describe("a device key approved elsewhere", () => {
  type Sent = { op: string; body: Record<string, unknown> };
  let sent: Sent[];
  let devices: Array<Record<string, unknown>>;
  const client = () => deviceClient("https://spaces.test/devices", async () => "vouch");
  const user = { name: "ana@example.test" };

  beforeEach(() => {
    [sent, devices, held.value, waiting.value] = [[], [], undefined, undefined];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body: string }) => {
      const op = String(url).split("/").pop()!;
      const body = JSON.parse(init.body) as Record<string, unknown>;
      sent.push({ op, body });
      const nonce = "n1";
      const data =
        op === "challenge" ? { nonce, challenge: await boundChallenge("approve", [body["devicePublicKey"] as string], nonce), credentialIds: ["AAAA"] }
        : op === "approve" ? { deviceId: "dev_1", expiresAt: 4_000_000_000 }
        : { passkeys: [], devices, delegations: [] };
      return Response.json({ success: true, data });
    }));
    vi.stubGlobal("PublicKeyCredential", class {});
    vi.stubGlobal("location", { hostname: "spaces.test" });
    const four = new Uint8Array(4).buffer;
    vi.stubGlobal("navigator", { userAgent: "Chrome/140", credentials: { get: vi.fn(async () => ({ id: "AAAA", response: { clientDataJSON: four, authenticatorData: four, signature: four } })) } });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  const elsewhere = async () => (await client().approveElsewhere())!;
  const idOf = async (publicKey: string) => `dev_${(await sha256Hex(publicKey)).slice(0, 32)}`;
  const EXPIRES = 4_000_000_000;

  it("approves the key in the link only with the code that app shows", async () => {
    const { publicKey, code } = await elsewhere();
    expect([isDeviceKey(publicKey), code]).toEqual([true, expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{8}$/)]);
    sent = [];
    for (const wrong of ["", "ABCD", await deviceCode("another")]) {
      await expect(client().approveOther(user, publicKey, wrong)).rejects.toMatchObject({ reason: "wrong-code" });
    }
    await expect(client().approveOther(user, "not-a-key", await deviceCode("not-a-key"))).rejects.toMatchObject({ reason: "wrong-code" });
    expect(sent).toEqual([]);

    await client().approveOther(user, publicKey, ` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)} `);
    expect(sent.map((s) => s.op)).toEqual(["challenge", "approve"]);
    expect(sent[0]!.body).toMatchObject({ purpose: "approve", devicePublicKey: publicKey });
    expect(held.value).toBeUndefined(); // the approving browser keeps no key of it
  });

  it("waits until its own key is listed, then keeps it", async () => {
    const { publicKey, approved } = await elsewhere();
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    devices = [{ id: "dev_9", label: "Chrome", createdAt: 1, expiresAt: 2 }];
    const done = approved(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(7_000);
    expect(held.value).toBeUndefined();
    const id = await idOf(publicKey);
    devices = [...devices, { id, label: "Xyne desktop app", createdAt: 1, expiresAt: EXPIRES }];
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(held.value).toMatchObject({ id, expiresAt: EXPIRES });
    expect(waiting.value).toBeUndefined();
  });

  it("offers the same key again after a restart, and finds it approved meanwhile", async () => {
    const first = await elsewhere();
    const again = await elsewhere();
    expect([again.publicKey, again.code]).toEqual([first.publicKey, first.code]);
    const id = await idOf(first.publicKey);
    devices = [{ id, label: "Xyne desktop app", createdAt: 1, expiresAt: EXPIRES }];
    expect(await client().approveElsewhere()).toBeNull();
    expect(held.value).toMatchObject({ id });
    // Another window finds the app approved; once it is removed, a new key is made.
    expect(await client().approveElsewhere()).toBeNull();
    devices = [];
    expect((await elsewhere()).publicKey).not.toBe(first.publicKey);
  });

  it("stops when told to, and gives up in the end, also when no answer comes", async () => {
    const [a, b] = [await elsewhere(), await elsewhere()];
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    const stop = new AbortController();
    const stopped = expect(a.approved(stop.signal)).rejects.toThrow();
    stop.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    await stopped;
    vi.stubGlobal("fetch", () => new Promise(() => undefined));
    const late = expect(b.approved(new AbortController().signal)).rejects.toMatchObject({ reason: "approval-timeout" });
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    await late;
    expect(held.value).toBeUndefined();
  });

  it("keeps an app's device to its last minute, since it can't renew here", async () => {
    vi.stubGlobal("navigator", { userAgent: "Chrome/140 Electron/38", credentials: {} });
    const soon = Math.floor(Date.now() / 1000) + 60;
    [held.value, devices] = [{ id: "dev_1", expiresAt: soon }, [{ id: "dev_1", label: "App", createdAt: 1, expiresAt: soon }]];
    await client().ensure(user, { recheck: true });
    held.value = { id: "dev_1", expiresAt: soon - 120 };
    await expect(client().ensure(user, { recheck: true })).rejects.toMatchObject({ reason: "passkeys-unsupported" });
  });
});
