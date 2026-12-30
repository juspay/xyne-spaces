/** Whole runs, from the queued payload to the result callback, with a stand-in model behind a stand-in data plane that seals the arguments a run lists. */
import { rmSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fillRefMarkers } from "xyne-claw-shared/text-refs";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();
type Args = Record<string, unknown>;
type Item = { text: string; reply?: boolean };
const m = vi.hoisted(() => ({ internalFetch: vi.fn(), callbackFetch: vi.fn(), records: new Map<string, Buffer>(), revealable: new Map<string, string>(), refs: 0, calls: [] as Array<{ name: string; args: object }>, requests: [] as string[] }));
// No bucket, and no connection but to the run's own model port.
vi.hoisted(() => {
  process.env["GCS_BUCKET_NAME"] = process.env["S3_BUCKET_NAME"] = "";
  process.env["XYNE_CLAW_DATA_DIR"] = `${process.env["TMPDIR"] ?? "/tmp"}/sealed-answers-${process.pid}-${Date.now()}`;
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (new URL(input instanceof Request ? input.url : input).hostname !== "127.0.0.1") throw new Error("no network in tests");
    return real(input, init);
  }) as typeof fetch;
});
vi.mock("../src/safe-fetch.js", async (original) => ({ ...(await original<object>()), internalFetch: m.internalFetch, callbackFetch: m.callbackFetch }));
vi.mock("../src/storage.js", async (original) => ({
  ...(await original<object>()),
  gcsRestoreSessionToDisk: async () => "missing",
  gcsUploadSessionFromDisk: async () => true,
  gcsDownloadResultMarker: async (key: string) => m.records.get(key) ?? null,
  gcsUploadResultMarker: async (key: string, data: Buffer) => { m.records.set(key, data); return true; },
}));

const { SERVER } = await import("../src/config.js");
const { executeRunFromPayload } = await import("../src/run-execution.js");

const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const seal = ({ text, reply: revealable }: Item) => {
  const ref = `r_${String(++m.refs).padStart(24, "0")}`;
  if (revealable) m.revealable.set(ref, text);
  return { ref, marker: `⟦ref:${ref}⟧`, facts: { chars: text.length, tokens: 1, empty: !text.trim() } };
};

/** The model's next reply as the data plane passes it on: a call's listed arguments sealed, or a sealed "Done." */
function modelReply(body: string): Response {
  m.requests.push(body);
  const { sealArgs = {}, replyArgs = [] } = JSON.parse(body) as { sealArgs?: Record<string, string[]>; replyArgs?: string[] };
  const frames: string[] = [];
  const sealed = (item: Item) => {
    const { ref, marker, facts } = seal(item);
    frames.push(`event: claw_ref\ndata: ${JSON.stringify({ ref, facts })}\n\n`);
    return marker;
  };
  const chunk = (delta: object, finish: string | null = null) =>
    frames.push(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  const call = m.calls.shift();
  if (call) {
    const args = structuredClone(call.args);
    for (const pointer of sealArgs[call.name] ?? []) sealAt(args, pointer.split("/").slice(1), (text) => sealed({ text, reply: replyArgs.includes(call.name) }));
    chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${m.refs}`, type: "function", function: { name: call.name, arguments: JSON.stringify(args) } }] });
    chunk({}, "tool_calls");
  } else {
    chunk({ role: "assistant", content: sealed({ text: "Done.", reply: true }) });
    chunk({}, "stop");
  }
  return new Response([...frames, "data: [DONE]\n\n"].join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}
function sealAt(node: unknown, [key, ...rest]: string[], sealed: (text: string) => string): void {
  if (!node || typeof node !== "object" || key === undefined) return;
  const at = node as Args;
  for (const k of key === "*" ? Object.keys(at) : [key]) {
    if (rest.length > 0) sealAt(at[k], rest, sealed);
    else if (typeof at[k] === "string" && at[k]) at[k] = sealed(at[k]);
  }
}

const logged: string[] = [];
beforeEach(() => {
  m.records.clear();
  m.revealable.clear();
  m.calls = [];
  m.requests = [];
  logged.length = 0;
  // Where the logger writes.
  const { _stdout, _stderr } = console as unknown as Record<"_stdout" | "_stderr", NodeJS.WriteStream>;
  for (const out of [_stdout, _stderr]) vi.spyOn(out, "write").mockImplementation((line) => logged.push(String(line)) > 0);
  m.callbackFetch.mockReset().mockImplementation(async () => reply(200));
  m.internalFetch.mockReset().mockImplementation(async (url: string, init?: { body?: string }) => {
    if (String(url).endsWith("/data-plane/ticket")) return reply(200, { success: true, data: { runId: "run_1", claimTicket: "t", platformCredentialRef: "p", classifierCredentialRef: "c" } });
    if (String(url).endsWith("/v1/runs/claim")) return reply(200, { leaseUntil: 1 });
    if (String(url).endsWith("/v1/llm")) return modelReply(init!.body!);
    if (String(url).endsWith("/v1/refs/seal")) return reply(200, { items: (JSON.parse(init!.body!).items as Item[]).map(seal) });
    return reply(200, { success: true, data: [] });
  });
});
afterEach(() => void vi.restoreAllMocks());
afterAll(() => rmSync(process.env["XYNE_CLAW_DATA_DIR"]!, { recursive: true, force: true }));

const payload = {
  sessionId: "s1", idempotencyKey: "root-1", sessionToken: "token", userId: "u1", agentSlug: "tester", conversationId: "c1", task: "x",
  callbackUrl: `${SERVER.authServiceUrl}/result`,
};
/** The result callbacks of one delivery of the run. */
async function results(more: object): Promise<Args[]> {
  m.callbackFetch.mockClear();
  await executeRunFromPayload({ ...payload, conversationId: `c${m.refs}`, ...more });
  return m.callbackFetch.mock.calls.filter(([url]) => url === payload.callbackUrl).map(([, init]) => JSON.parse(init.body) as Args);
}
/** What claw-auth delivers of a callback. */
const delivered = (body: Args | undefined) => fillRefMarkers(body, m.revealable) as Args;
/** Everything the runtime sent to claw-auth, recorded or logged. */
const leftTheRun = () => [
  ...m.callbackFetch.mock.calls.map(([, init]) => String(init?.body)),
  ...m.internalFetch.mock.calls.filter(([url]) => !/\/v1\//.test(String(url))).map(([, init]) => String(init?.body)),
  ...[...m.records.values()].map(String),
  ...logged,
].join("\n");

const twin = { agentSlug: "digital-twin", eventType: "USER_MENTIONED" };

vi.setConfig({ testTimeout: 30_000 });

describe("the twin's delivery", () => {
  it("carries its words as markers and its facts as they are", async () => {
    m.calls = [{ name: "twin_deliver", args: { action: "react_and_reply", emoji: "✅", message: "Blue otters ship Friday", destination: "channel", destination_channel_id: "ch_1", destination_reason: "The otters live there", reasoning: "Otter plan says so [clf-a#1]" } }];
    const [sent] = await results(twin);
    expect(sent!["twinDelivery"]).toMatchObject({ action: "react_and_reply", emoji: "✅", destination: { kind: "channel", channelId: "ch_1" } });
    expect(delivered(sent)["twinDelivery"]).toMatchObject({ message: "Blue otters ship Friday", destinationReason: "The otters live there", reasoning: "Otter plan says so [clf-a#1]" });
    expect(leftTheRun()).toContain("Tool call: twin_deliver");
    expect(leftTheRun()).not.toMatch(/otter/i);
  });

  it("asks again when the message is blank", async () => {
    m.calls = [{ name: "twin_deliver", args: { action: "reply", message: "  " } }, { name: "twin_deliver", args: { action: "reply", message: "On it" } }];
    const [sent] = await results(twin);
    expect(delivered(sent)["twinDelivery"]).toMatchObject({ action: "reply", message: "On it" });
  });

  it.each([{ action: "react", emoji: "👍" }, { action: "ignore" }])("delivers $action", async (args) => {
    m.calls = [{ name: "twin_deliver", args }];
    expect(await results(twin)).toEqual([expect.objectContaining({ status: "completed", result: "", twinDelivery: args })]);
  });
});

/** The results of a run of an agent with `outputFormat` whose model submits `args`. */
const answer = (outputFormat: object, args: object) => {
  m.records.clear();
  m.calls = [{ name: "submit-result", args }];
  return results({ agentConfig: { outputFormat } });
};

describe("the answer of an agent with an output format", () => {
  it("is a marker when it is markdown", async () => {
    const [sent] = await answer({ type: "markdown" }, { markdown: "# Otters\n\nThey swim." });
    expect(sent).toMatchObject({ status: "completed", result: expect.stringMatching(/^⟦ref:r_\d{24}⟧$/) });
    expect(delivered(sent)["result"]).toBe("# Otters\n\nThey swim.");
    expect(leftTheRun()).not.toMatch(/otter/i);
  });

  it("is the model's closing text when the markdown is blank", async () => {
    const [sent] = await answer({ type: "markdown" }, { markdown: " \n" });
    expect(delivered(sent)["result"]).toBe("Done.");
  });
});

const TICKET = {
  type: "object",
  required: ["title", "priority", "points"],
  properties: {
    title: { type: "string" },
    priority: { type: "string", enum: ["low", "high"] },
    due: { type: "string", format: "date" },
    code: { type: "string", pattern: "^T-" },
    kind: { const: "ticket" },
    points: { type: "integer" },
    done: { type: "boolean" },
    steps: { type: "array", items: { type: "object", properties: { note: { type: "string" } } } },
    tags: { type: "array", items: { type: "string" } },
  },
};
const ticket = { title: 'The "blue" otter\nswims', priority: "high", due: "2030-01-02", code: "T-1", kind: "ticket", points: 3, done: false, steps: [{ note: "Feed the otter" }], tags: ["otter", "river"] };
const as = (schema: object, template?: string) => ({ type: "json", schema, ...(template ? { template } : {}) });

describe("the answer of an agent with a JSON format", () => {
  it("keeps its keys, numbers and booleans, holds markers for its texts, and opens to the same JSON", async () => {
    const [sent] = await answer(as(TICKET), ticket);
    const marker = expect.stringMatching(/^⟦ref:r_\d{24}⟧$/);
    expect(JSON.parse(sent!["result"] as string)).toEqual({ title: marker, priority: marker, due: marker, code: marker, kind: marker, points: 3, done: false, steps: [{ note: marker }], tags: [marker, marker] });
    expect(JSON.parse(delivered(sent)["result"] as string)).toEqual(ticket);
    expect(leftTheRun()).not.toMatch(/otter|river/i);
  });

  it.each([
    ["behind a $ref", { type: "object", properties: { a: { $ref: "#/$defs/t" } }, $defs: { t: { type: "string" } } }, { a: "otter" }],
    ["under free-form keys", { type: "object", additionalProperties: { type: "string" } }, { first: "otter", second: "river" }],
    ["past the 64th field", { type: "object", properties: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`f${i}`, { type: "string" }])) }, Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`f${i}`, `otter ${i}`]))],
    ["with a length limit", { type: "object", properties: { a: { type: "string", maxLength: 10 }, n: { type: "integer" } } }, { a: "otter", n: 1 }],
  ])("holds no readable text %s", async (_name, schema, value) => {
    const [sent] = await answer(as(schema), value);
    expect(JSON.parse(delivered(sent)["result"] as string)).toEqual(value);
    expect(leftTheRun()).not.toMatch(/otter|river/i);
  });

  it("is rendered by its template with markers", async () => {
    const [sent] = await answer(as(TICKET, "**{{title}}** ({{priority}})\n{{#each steps}}- {{note}}\n{{/each}}{{tags}}"), ticket);
    expect(sent!["result"]).toMatch(/^(⟦ref:r_\d{24}⟧|\s)+$/);
    expect(delivered(sent)["result"]).toBe('**The "blue" otter\nswims** (high)\n- Feed the otter\notter, river');
    expect(leftTheRun()).not.toMatch(/otter|river/i);
  });

  it("is the bare text when it is one string", async () => {
    const [sent] = await answer(as({ type: "string" }), { result: 'An "otter"' });
    expect(sent!["result"]).toMatch(/^⟦ref:r_\d{24}⟧$/);
    expect(delivered(sent)["result"]).toBe('An "otter"');
    expect(delivered((await answer(as({ type: "string", enum: ["yes", "no"] }), { result: "yes" }))[0])["result"]).toBe("yes");
  });

  it.each([
    ["a missing field", { title: "x", points: 1 }],
    ["a value outside its enum", { ...ticket, priority: "urgent" }],
    ["a text for a number", { ...ticket, points: "many" }],
  ])("is not accepted with %s", async (_name, wrong) => {
    const [sent] = await answer(as(TICKET), wrong);
    expect(delivered(sent)["result"]).toBe("Done.");
  });

  const again = { conversationId: "c1", agentConfig: { outputFormat: as(TICKET) } };

  it("is delivered again from its record as the same JSON, without a new run", async () => {
    m.callbackFetch.mockImplementation(async () => reply(400));
    m.calls = [{ name: "submit-result", args: ticket }];
    await results(again);
    m.callbackFetch.mockImplementation(async () => reply(200));
    const asked = m.requests.length;
    const sent = await results({ ...again, sessionId: "s2" });
    expect(m.requests).toHaveLength(asked);
    expect(sent).toEqual([expect.objectContaining({ sessionId: "s2", answerSession: "s1" })]);
    expect(JSON.parse(delivered(sent[0])["result"] as string)).toEqual(ticket);
    expect(leftTheRun()).not.toMatch(/otter|river/i);
  });

  it.each([{ userId: "u2" }, { conversationId: "c2" }, { agentSlug: "other" }])("is not delivered to a run with $userId$conversationId$agentSlug", async (other) => {
    m.calls = [{ name: "submit-result", args: ticket }];
    const [first] = await results(again);
    const asked = m.requests.length;
    const sent = await results({ ...again, ...other });
    expect(m.requests.length).toBeGreaterThan(asked);
    expect(sent.map((body) => body["result"])).not.toContain(first!["result"]);
  });
});
